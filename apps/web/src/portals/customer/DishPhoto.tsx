// A dish's photo at the size it is shown, or its first letter when it has none.
import { imageSized } from './format';

export function DishPhoto({ url, name, alt, size, eager = false }: { url: string | null | undefined; name: string; alt: string; size: number; eager?: boolean }) {
  const box = { width: size, height: size };
  return url ? (
    <img
      src={imageSized(url, size, size)}
      alt={alt}
      width={size}
      height={size}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      style={box}
      className="shrink-0 rounded-md bg-warm-ivory object-cover"
    />
  ) : (
    <div
      aria-hidden="true"
      data-letter-tile=""
      style={box}
      className="flex shrink-0 items-center justify-center rounded-md border border-antique-gold/30 bg-warm-ivory font-brand text-xl font-bold text-royal-gold"
    >
      {name.slice(0, 1).toUpperCase()}
    </div>
  );
}
