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
            stroke="#BF3E0A"
            strokeWidth="1.75"
          />
          <polygon points="8,3.6 12.2,11.8 3.8,11.8" fill="#BF3E0A" />
        </svg>
      </span>
    );
  }

  const color = dietType === 'EGG' ? '#CA6302' : '#16823B';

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
