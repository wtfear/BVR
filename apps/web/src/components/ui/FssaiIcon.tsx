import type { DietType } from '../../api/types';

export interface FssaiIconProps {
  dietType: DietType;
  size?: number;
  className?: string;
  showEggLabel?: boolean;
  label?: string;
}

const DEFAULT_LABELS: Record<DietType, string> = {
  VEG: 'Vegetarian',
  NON_VEG: 'Non-Vegetarian',
  EGG: 'Contains Egg',
};

// Statutory colours from the frozen UX spec (UX:L64-65, L91-93; BD-R37), each AA on white. They are never theme
// tokens: the urgent-UI red #BF3E0A is not the non-veg mark (Slice 3.6a audit fix).
const FSSAI_COLOURS: Record<DietType, string> = {
  VEG: '#15803D',
  NON_VEG: '#92400E',
  EGG: '#B45309',
};

/** Statutory FSSAI Veg / Non-Veg / Egg symbol rendered with 1.75px stroke. */
export function FssaiIcon({
  dietType,
  size = 16,
  className = '',
  showEggLabel = false,
  label,
}: FssaiIconProps) {
  const ariaLabel = label ?? DEFAULT_LABELS[dietType];

  if (dietType === 'NON_VEG') {
    return (
      <span className={`inline-flex items-center gap-1 shrink-0 ${className}`}>
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          role="img"
          aria-label={ariaLabel}
          className="shrink-0"
        >
          <rect
            x="1.25"
            y="1.25"
            width="13.5"
            height="13.5"
            rx="2"
            fill="#FFFFFF"
            stroke={FSSAI_COLOURS.NON_VEG}
            strokeWidth="1.75"
          />
          <polygon points="8,3.6 12.2,11.8 3.8,11.8" fill={FSSAI_COLOURS.NON_VEG} />
        </svg>
      </span>
    );
  }

  const color = FSSAI_COLOURS[dietType];

  return (
    <span className={`inline-flex items-center gap-1 shrink-0 ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        role="img"
        aria-label={ariaLabel}
        className="shrink-0"
      >
        <rect
          x="1.25"
          y="1.25"
          width="13.5"
          height="13.5"
          rx="2"
          fill="#FFFFFF"
          stroke={color}
          strokeWidth="1.75"
        />
        <circle cx="8" cy="8" r="3.8" fill={color} />
      </svg>
      {dietType === 'EGG' && showEggLabel ? (
        <span className="text-[11px] font-bold uppercase tracking-wide text-rust-brown">
          Egg
        </span>
      ) : null}
    </span>
  );
}
