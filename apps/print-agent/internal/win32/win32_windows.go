//go:build windows

// Package win32 is the Counter PC's Windows UX (C2:L667): the always-on-top alert pill that floats over Petpooja
// without taking focus (WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW), the chime and alarm through
// PlaySound, and the speaker mute/volume read from the Core Audio endpoint for HEARTBEAT. Constants, vtable slots
// and GUIDs are taken from the Windows 10 SDK headers (winuser.h, wingdi.h, playsoundapi.h, mmdeviceapi.h,
// endpointvolume.h, combaseapi.h).
package win32

import (
	"errors"
	"fmt"
	"math"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"

	"github.com/wtfear/BVR/apps/print-agent/internal/overlay"
)

var (
	user32 = windows.NewLazySystemDLL("user32.dll")
	gdi32  = windows.NewLazySystemDLL("gdi32.dll")
	winmm  = windows.NewLazySystemDLL("winmm.dll")
	ole32  = windows.NewLazySystemDLL("ole32.dll")

	pRegisterClassExW  = user32.NewProc("RegisterClassExW")
	pCreateWindowExW   = user32.NewProc("CreateWindowExW")
	pDefWindowProcW    = user32.NewProc("DefWindowProcW")
	pGetMessageW       = user32.NewProc("GetMessageW")
	pTranslateMessage  = user32.NewProc("TranslateMessage")
	pDispatchMessageW  = user32.NewProc("DispatchMessageW")
	pPostMessageW      = user32.NewProc("PostMessageW")
	pPostQuitMessage   = user32.NewProc("PostQuitMessage")
	pShowWindow        = user32.NewProc("ShowWindow")
	pSetWindowPos      = user32.NewProc("SetWindowPos")
	pInvalidateRect    = user32.NewProc("InvalidateRect")
	pBeginPaint        = user32.NewProc("BeginPaint")
	pEndPaint          = user32.NewProc("EndPaint")
	pFillRect          = user32.NewProc("FillRect")
	pDrawTextW         = user32.NewProc("DrawTextW")
	pGetClientRect     = user32.NewProc("GetClientRect")
	pGetSystemMetrics  = user32.NewProc("GetSystemMetrics")
	pGetWindowLongPtrW = user32.NewProc("GetWindowLongPtrW")
	pIsWindowVisible   = user32.NewProc("IsWindowVisible")
	pCreateSolidBrush  = gdi32.NewProc("CreateSolidBrush")
	pCreateFontW       = gdi32.NewProc("CreateFontW")
	pSelectObject      = gdi32.NewProc("SelectObject")
	pDeleteObject      = gdi32.NewProc("DeleteObject")
	pSetTextColor      = gdi32.NewProc("SetTextColor")
	pSetBkMode         = gdi32.NewProc("SetBkMode")
	pPlaySoundW        = winmm.NewProc("PlaySoundW")
	pCoCreateInstance  = ole32.NewProc("CoCreateInstance")
)

const (
	wsPopup        = 0x80000000
	wsExTopmost    = 0x00000008
	wsExToolwindow = 0x00000080
	wsExNoactivate = 0x08000000
	csHredraw      = 0x0002
	csVredraw      = 0x0001
	swHide         = 0
	swShowNoActive = 4
	swpNoActivate  = 0x0010
	swpShowWindow  = 0x0040
	hwndTopmost    = ^uintptr(0) // (HWND)-1
	wmPaint        = 0x000F
	wmDestroy      = 0x0002
	wmClose        = 0x0010
	wmApp          = 0x8000
	smCxScreen     = 0
	dtCenter       = 0x0001
	dtVcenter      = 0x0004
	dtSingleline   = 0x0020
	transparentBk  = 1
	fwBold         = 700
	defaultCharset = 1
	cleartypeQual  = 5
	gwlExStyle     = ^uintptr(19) // -20
	sndAsync       = 0x0001
	sndNodefault   = 0x0002
	sndMemory      = 0x0004
	pillWidth      = 560
	pillHeight     = 48
	pillMargin     = 16
	ExStyle        = wsExTopmost | wsExNoactivate | wsExToolwindow
)

type wndClassExW struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     windows.Handle
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       uintptr
}

type rect struct{ left, top, right, bottom int32 }

type msg struct {
	hwnd    uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      struct{ x, y int32 }
	private uint32
}

type paintStruct struct {
	hdc         uintptr
	fErase      int32
	rcPaint     rect
	fRestore    int32
	fIncUpdate  int32
	rgbReserved [32]byte
}

// rgb is a COLORREF (0x00BBGGRR).
func rgb(r, g, b uint32) uintptr { return uintptr(r | g<<8 | b<<16) }

// Pill colours: white text on espresso (Info), amber, red and slate; each >= 4.5:1.
var pillColour = map[overlay.Kind]uintptr{
	overlay.Info:    rgb(0x30, 0x23, 0x14),
	overlay.Amber:   rgb(0x92, 0x40, 0x0E),
	overlay.Red:     rgb(0x99, 0x1B, 0x1B),
	overlay.Offline: rgb(0x37, 0x41, 0x51),
}

// Pill is the alert window. One per process.
type Pill struct {
	hwnd uintptr
	view atomic.Value // overlay.View
	font uintptr
	done chan struct{}
}

var (
	current   atomic.Pointer[Pill]
	classOnce sync.Once
	classErr  error
	className = windows.StringToUTF16Ptr("NagarajuAlertPill")
	wndProc   = windows.NewCallback(func(hwnd, m, w, l uintptr) uintptr {
		p := current.Load()
		switch {
		case p == nil:
		case m == wmApp:
			p.apply()
			return 0
		case m == wmPaint:
			p.paint(hwnd)
			return 0
		case m == wmDestroy:
			pPostQuitMessage.Call(0)
			return 0
		}
		r, _, _ := pDefWindowProcW.Call(hwnd, m, w, l)
		return r
	})
)

// NewPill creates the hidden pill window on its own OS thread with its own message loop.
func NewPill() (*Pill, error) {
	if current.Load() != nil {
		return nil, errors.New("win32: the pill already exists")
	}
	p := &Pill{done: make(chan struct{})}
	p.view.Store(overlay.View{})
	ready := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		defer close(p.done)
		var inst windows.Handle
		if err := windows.GetModuleHandleEx(0, nil, &inst); err != nil {
			ready <- err
			return
		}
		classOnce.Do(func() {
			wc := wndClassExW{style: csHredraw | csVredraw, lpfnWndProc: wndProc, hInstance: inst, lpszClassName: className}
			wc.cbSize = uint32(unsafe.Sizeof(wc))
			if r, _, err := pRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
				classErr = fmt.Errorf("win32: RegisterClassExW: %w", err)
			}
		})
		if classErr != nil {
			ready <- classErr
			return
		}
		x := screenWidth() - pillWidth - pillMargin
		hwnd, _, err := pCreateWindowExW.Call(ExStyle, uintptr(unsafe.Pointer(className)),
			uintptr(unsafe.Pointer(windows.StringToUTF16Ptr("Nagaraju alerts"))), wsPopup,
			uintptr(x), pillMargin, pillWidth, pillHeight, 0, 0, uintptr(inst), 0)
		if hwnd == 0 {
			ready <- fmt.Errorf("win32: CreateWindowExW: %w", err)
			return
		}
		p.hwnd = hwnd
		p.font, _, _ = pCreateFontW.Call(negative(22), 0, 0, 0, fwBold, 0, 0, 0, defaultCharset, 0, 0, cleartypeQual, 0,
			uintptr(unsafe.Pointer(windows.StringToUTF16Ptr("Segoe UI"))))
		current.Store(p)
		ready <- nil
		var m msg
		for {
			r, _, _ := pGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
			if int32(r) <= 0 {
				break
			}
			pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
			pDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
		}
		if p.font != 0 {
			pDeleteObject.Call(p.font)
		}
		current.Store(nil)
	}()
	if err := <-ready; err != nil {
		return nil, err
	}
	return p, nil
}

func negative(n int) uintptr { return uintptr(int32(-n)) & 0xffffffff }

func screenWidth() int {
	w, _, _ := pGetSystemMetrics.Call(smCxScreen)
	if int32(w) < pillWidth {
		return pillWidth + 2*pillMargin
	}
	return int(int32(w))
}

// Show sets what the pill shows; Hidden hides it. Safe from any goroutine.
func (p *Pill) Show(v overlay.View) {
	p.view.Store(v)
	pPostMessageW.Call(p.hwnd, wmApp, 0, 0)
}

// Close destroys the window and ends its thread.
func (p *Pill) Close() {
	pPostMessageW.Call(p.hwnd, wmClose, 0, 0)
	<-p.done
}

// Visible reports whether the window is shown (tests and the loopback status).
func (p *Pill) Visible() bool {
	r, _, _ := pIsWindowVisible.Call(p.hwnd)
	return r != 0
}

// ExtendedStyle returns the window's WS_EX_* bits (tests prove TOPMOST | NOACTIVATE | TOOLWINDOW).
func (p *Pill) ExtendedStyle() uint32 {
	r, _, _ := pGetWindowLongPtrW.Call(p.hwnd, gwlExStyle)
	return uint32(r)
}

func (p *Pill) apply() {
	v := p.view.Load().(overlay.View)
	if v.Kind == overlay.Hidden {
		pShowWindow.Call(p.hwnd, swHide)
		return
	}
	x := screenWidth() - pillWidth - pillMargin
	pSetWindowPos.Call(p.hwnd, hwndTopmost, uintptr(x), pillMargin, pillWidth, pillHeight, swpNoActivate|swpShowWindow)
	pShowWindow.Call(p.hwnd, swShowNoActive)
	pInvalidateRect.Call(p.hwnd, 0, 1)
}

func (p *Pill) paint(hwnd uintptr) {
	var ps paintStruct
	hdc, _, _ := pBeginPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
	defer pEndPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
	v := p.view.Load().(overlay.View)
	var rc rect
	pGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
	brush, _, _ := pCreateSolidBrush.Call(pillColour[v.Kind])
	pFillRect.Call(hdc, uintptr(unsafe.Pointer(&rc)), brush)
	pDeleteObject.Call(brush)
	if p.font != 0 {
		pSelectObject.Call(hdc, p.font)
	}
	pSetBkMode.Call(hdc, transparentBk)
	pSetTextColor.Call(hdc, rgb(0xFF, 0xFF, 0xFF))
	text, _ := windows.UTF16FromString(v.Text)
	pDrawTextW.Call(hdc, uintptr(unsafe.Pointer(&text[0])), uintptr(len(text)-1), uintptr(unsafe.Pointer(&rc)), dtCenter|dtVcenter|dtSingleline)
}

// The sounds stay referenced for the life of the process: SND_ASYNC | SND_MEMORY plays from this memory.
var (
	chime = overlay.ChimeWAV()
	alarm = overlay.AlarmWAV()
)

// Play starts a sound without waiting; a newer sound replaces one still playing.
func Play(s overlay.Sound) error {
	var b []byte
	switch s {
	case overlay.Chime:
		b = chime
	case overlay.Alarm:
		b = alarm
	default:
		return nil
	}
	if r, _, err := pPlaySoundW.Call(uintptr(unsafe.Pointer(&b[0])), 0, sndMemory|sndAsync|sndNodefault); r == 0 {
		return fmt.Errorf("win32: PlaySoundW: %w", err)
	}
	return nil
}

// Core Audio (mmdeviceapi.h, endpointvolume.h).
var (
	clsidMMDeviceEnumerator = windows.GUID{Data1: 0xBCDE0395, Data2: 0xE52F, Data3: 0x467C, Data4: [8]byte{0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}}
	iidIMMDeviceEnumerator  = windows.GUID{Data1: 0xA95664D2, Data2: 0x9614, Data3: 0x4F35, Data4: [8]byte{0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}}
	iidIAudioEndpointVolume = windows.GUID{Data1: 0x5CDF2C82, Data2: 0x841E, Data3: 0x4546, Data4: [8]byte{0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A}}
)

const (
	clsctxAll = 0x1 | 0x2 | 0x4 | 0x10
	eRender   = 0
	eConsole  = 0
	// vtable slots (0 QueryInterface, 1 AddRef, 2 Release)
	slotRelease                    = 2
	slotGetDefaultAudioEndpoint    = 4  // IMMDeviceEnumerator
	slotActivate                   = 3  // IMMDevice
	slotGetMasterVolumeLevelScalar = 9  // IAudioEndpointVolume
	slotGetMute                    = 15 // IAudioEndpointVolume
)

func vcall(obj unsafe.Pointer, slot int, args ...uintptr) uintptr {
	vtbl := *(*unsafe.Pointer)(obj)
	fn := *(*uintptr)(unsafe.Add(vtbl, slot*int(unsafe.Sizeof(uintptr(0)))))
	r, _, _ := syscall.SyscallN(fn, append([]uintptr{uintptr(obj)}, args...)...)
	return r
}

func hr(r uintptr, what string) error {
	if int32(r) < 0 {
		return fmt.Errorf("win32: %s: HRESULT %#x", what, uint32(r))
	}
	return nil
}

// ReadAudio returns the default playback device's mute state and master volume (0-100).
func ReadAudio() (muted bool, volumePct int, err error) {
	type result struct {
		muted bool
		vol   int
		err   error
	}
	ch := make(chan result, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if err := windows.CoInitializeEx(0, windows.COINIT_MULTITHREADED); err != nil && !errors.Is(err, syscall.Errno(1)) { // S_FALSE: already
			ch <- result{err: fmt.Errorf("win32: CoInitializeEx: %w", err)}
			return
		}
		defer windows.CoUninitialize()
		var enum, dev, vol unsafe.Pointer
		r, _, _ := pCoCreateInstance.Call(uintptr(unsafe.Pointer(&clsidMMDeviceEnumerator)), 0, clsctxAll,
			uintptr(unsafe.Pointer(&iidIMMDeviceEnumerator)), uintptr(unsafe.Pointer(&enum)))
		if err := hr(r, "CoCreateInstance(MMDeviceEnumerator)"); err != nil {
			ch <- result{err: err}
			return
		}
		defer vcall(enum, slotRelease)
		if err := hr(vcall(enum, slotGetDefaultAudioEndpoint, eRender, eConsole, uintptr(unsafe.Pointer(&dev))), "GetDefaultAudioEndpoint"); err != nil {
			ch <- result{err: err}
			return
		}
		defer vcall(dev, slotRelease)
		if err := hr(vcall(dev, slotActivate, uintptr(unsafe.Pointer(&iidIAudioEndpointVolume)), clsctxAll, 0, uintptr(unsafe.Pointer(&vol))), "Activate(IAudioEndpointVolume)"); err != nil {
			ch <- result{err: err}
			return
		}
		defer vcall(vol, slotRelease)
		var level float32
		var mute int32
		if err := hr(vcall(vol, slotGetMasterVolumeLevelScalar, uintptr(unsafe.Pointer(&level))), "GetMasterVolumeLevelScalar"); err != nil {
			ch <- result{err: err}
			return
		}
		if err := hr(vcall(vol, slotGetMute, uintptr(unsafe.Pointer(&mute))), "GetMute"); err != nil {
			ch <- result{err: err}
			return
		}
		ch <- result{muted: mute != 0, vol: int(math.Round(float64(min(1, max(0, level))) * 100))}
	}()
	res := <-ch
	return res.muted, res.vol, res.err
}
