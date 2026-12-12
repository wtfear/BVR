// @bvr/mock-printer - dev-only virtual ESC/POS printers (DX §6 item 1). No workspace imports.
// Slice 2.9 holds the TCP printers (slips, beeps, DLE EOT status, faults); the :9199 browser console is Slice 3.1.
import { createServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

export const PACKAGE = '@bvr/mock-printer' as const;
export const PORTS = { COUNTER_BILL: 9100, KITCHEN_KOT: 9101, UI: 9199 } as const;

export type PrinterRole = 'COUNTER_BILL' | 'KITCHEN_KOT';
/** HUNG accepts the connection and never reads or answers. OFFLINE = close(). */
export type Fault = 'ONLINE' | 'PAPER_OUT' | 'COVER_OPEN' | 'HUNG';
export interface Slip { role: PrinterRole; text: string; beeps: number; raw: string }
export interface MockPrinter {
  readonly port: number;
  readonly slips: Slip[];
  setFault(f: Fault): void;
  close(): Promise<void>;
}

const CUT = '\x1DVB\x00';
// eslint-disable-next-line no-control-regex -- ESC/POS commands are control bytes
const COMMANDS = /\x1B@|\x1BE[\s\S]|\x1BB[\s\S]{2}|\x1D[B!][\s\S]/g;
// eslint-disable-next-line no-control-regex
const STATUS = /\x10\x04([\x01-\x04])/g;

/** Real-time status byte n (Epson DLE EOT): 0x12 = fine; n=2 bit 2 cover, bit 5 paper end; n=4 bits 5-6 paper end. */
function statusByte(n: number, f: Fault): number {
  if (n === 2) return f === 'COVER_OPEN' ? 0x16 : f === 'PAPER_OUT' ? 0x32 : 0x12;
  if (n === 4) return f === 'PAPER_OUT' ? 0x72 : 0x12;
  return n === 1 && f !== 'ONLINE' ? 0x1a : 0x12;
}

function toSlip(role: PrinterRole, raw: string): Slip {
  const beep = raw.lastIndexOf('\x1BB');
  return { role, raw, beeps: beep < 0 ? 0 : raw.charCodeAt(beep + 2), text: raw.replace(COMMANDS, '') };
}

export async function startMockPrinter(o: { role: PrinterRole; port: number; host?: string; onSlip?: (s: Slip) => void }): Promise<MockPrinter> {
  let fault: Fault = 'ONLINE';
  const slips: Slip[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s)).on('error', () => s.destroy());
    if (fault === 'HUNG') { s.pause(); return; }
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString('latin1');
      const replies = [...buf.matchAll(STATUS)].map((m) => statusByte(m[1]!.charCodeAt(0), fault));
      if (replies.length > 0) { buf = buf.replace(STATUS, ''); s.write(Buffer.from(replies)); }
      for (let i = buf.indexOf(CUT); i >= 0; i = buf.indexOf(CUT)) {
        const slip = toSlip(o.role, buf.slice(0, i));
        buf = buf.slice(i + CUT.length);
        slips.push(slip);
        o.onSlip?.(slip);
      }
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(o.port, o.host ?? '127.0.0.1', resolve); });
  const port = (server.address() as AddressInfo).port;
  return {
    port, slips,
    setFault: (f) => { fault = f; },
    close: () => new Promise((resolve) => { server.close(() => resolve()); for (const s of sockets) s.destroy(); }),
  };
}
