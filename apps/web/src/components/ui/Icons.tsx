import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function baseProps(size = 20, rest: SVGProps<SVGSVGElement>): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    ...rest,
  };
}

export function ReceiptIcon({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...baseProps(size, rest)}>
      <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" />
      <path d="M8 7h8" />
      <path d="M8 11h8" />
      <path d="M8 15h5" />
    </svg>
  );
}

export function WifiOffIcon({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...baseProps(size, rest)}>
      <path d="M2 2l20 20" />
      <path d="M8.5 16.5a5 5 0 0 1 7 0" />
      <path d="M2 8.82a15 15 0 0 1 4.17-2.65" />
      <path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76" />
      <path d="M16.85 11.25a10 10 0 0 1 2.22 1.68" />
      <path d="M5 12.86a10 10 0 0 1 5.17-2.89" />
      <circle cx="12" cy="20" r="1" />
    </svg>
  );
}

export function AlertTriangleIcon({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...baseProps(size, rest)}>
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

export function RefreshIcon({ size = 18, ...rest }: IconProps) {
  return (
    <svg {...baseProps(size, rest)}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

export function ClockIcon({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...baseProps(size, rest)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function ChevronLeftIcon({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...baseProps(size, rest)}>
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

export function ShieldCheckIcon({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...baseProps(size, rest)}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

/** Every icon below is a line drawing on the same 24 px grid: one path per shape. */
export function line(paths: readonly string[]) {
  return function LineIcon({ size = 20, ...rest }: IconProps) {
    return (
      <svg {...baseProps(size, rest)}>
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    );
  };
}

export const CartIcon = /*#__PURE__*/ line([
  'M2.5 3.5h2.2l2.4 11.2a1.8 1.8 0 0 0 1.8 1.4h8.3a1.8 1.8 0 0 0 1.8-1.4l1.5-7.2H5.6',
  'M9 20.2h.01',
  'M17.5 20.2h.01',
]);
export const BellIcon = /*#__PURE__*/ line(['M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9', 'M10 20a2.2 2.2 0 0 0 4 0']);
export const CheckIcon = /*#__PURE__*/ line(['m5 12.5 4.5 4.5L19 7']);
export const CloseIcon = /*#__PURE__*/ line(['M6 6l12 12', 'M18 6 6 18']);
