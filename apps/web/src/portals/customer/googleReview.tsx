// BD-162 (owner 2026-12-22): "Review us on Google" on a delivered order's page, which the WhatsApp delivered message
// opens (View Order, BD-151), so the approved Meta template stays as it is. Shown to every delivered order, whatever its
// rating here: Google does not allow asking only happy customers. Hidden until VITE_GOOGLE_REVIEW_URL is set.
import { useI18n } from '../../i18n/I18nProvider';

/** Only an https Google review link (Business Profile "Ask for reviews" short link, the review form, or a Maps short link). */
export function googleReviewUrlFrom(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return null;
    const ok =
      (u.hostname === 'g.page' && u.pathname.startsWith('/r/')) ||
      (u.hostname === 'search.google.com' && u.pathname === '/local/writereview' && u.searchParams.has('placeid')) ||
      (u.hostname === 'maps.app.goo.gl' && u.pathname.length > 1);
    return ok ? value : null;
  } catch {
    return null;
  }
}

export function googleReviewUrl(): string | null {
  return googleReviewUrlFrom(import.meta.env.VITE_GOOGLE_REVIEW_URL);
}

export function GoogleReviewButton({ url }: { url: string | null }) {
  const { locale } = useI18n();
  if (url === null) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 py-2.5 text-sm font-bold text-burnt-brown no-underline hover:bg-warm-ivory print:hidden"
    >
      <span aria-hidden="true" className="text-champagne-gold">★</span>
      {locale === 'te' ? 'Google లో మాకు రివ్యూ ఇవ్వండి' : 'Review us on Google'}
    </a>
  );
}
