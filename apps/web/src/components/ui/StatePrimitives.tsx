import { useEffect, useState, type ReactNode } from 'react';
import type { SseConnectionState } from '../../api/sse';
import { useI18n } from '../../i18n/I18nProvider';
import { AlertTriangleIcon, ClockIcon, RefreshIcon, WifiOffIcon } from './Icons';

const RECONNECT_BANNER_DELAY_MS = 3000;

export interface OfflineBannerProps {
  message?: string;
  subtitle?: string;
  variant?: 'default' | 'rider';
  className?: string;
}

export function OfflineBanner({
  message,
  subtitle,
  variant = 'default',
  className = '',
}: OfflineBannerProps) {
  const { t } = useI18n();
  const isRider = variant === 'rider';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`w-full px-4 py-2.5 flex items-center gap-3 ${
        isRider
          ? 'bg-champagne-gold text-dark-espresso border-b-2 border-rust-brown font-extrabold'
          : 'bg-offline-bg text-offline-ink border-b border-antique-gold/40 font-semibold'
      } ${className}`}
    >
      <WifiOffIcon size={18} className="shrink-0" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="m-0 leading-snug">{message ?? t('offlineTitle')}</p>
        {subtitle ? (
          <p className="m-0 mt-0.5 text-xs opacity-90">{subtitle}</p>
        ) : null}
      </div>
    </div>
  );
}

export interface SseStatusBannerProps {
  state: SseConnectionState;
  onRefresh?: () => void;
  variant?: 'default' | 'rider';
  className?: string;
}

export function SseStatusBanner({
  state,
  onRefresh,
  variant = 'default',
  className = '',
}: SseStatusBannerProps) {
  const { t } = useI18n();
  const [showReconnecting, setShowReconnecting] = useState(false);

  useEffect(() => {
    if (state !== 'reconnecting') {
      setShowReconnecting(false);
      return;
    }
    const timer = window.setTimeout(() => setShowReconnecting(true), RECONNECT_BANNER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  if (state === 'connected' || (state === 'reconnecting' && !showReconnecting)) {
    return null;
  }

  if (state === 'offline') {
    return (
      <div
        role="status"
        aria-live="polite"
        className={`w-full px-4 py-2.5 flex items-center justify-between gap-3 border-b-2 ${
          variant === 'rider'
            ? 'bg-non-veg-red text-crisp-white border-dark-espresso font-extrabold'
            : 'bg-danger-soft text-non-veg-red border-non-veg-red font-bold'
        } ${className}`}
      >
        <div className="flex items-center gap-2.5 text-sm">
          <WifiOffIcon size={18} className="shrink-0" />
          <span>{t('sseOffline')}</span>
        </div>
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg bg-non-veg-red px-3 py-1.5 text-xs font-bold text-crisp-white hover:opacity-95"
          >
            <RefreshIcon size={14} />
            <span>{t('refresh')}</span>
          </button>
        ) : null}
      </div>
    );
  }

  const isStale = state === 'stale';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`w-full px-4 py-2 flex items-center justify-between gap-3 border-b ${
        isStale
          ? 'bg-champagne-gold text-dark-espresso border-rust-brown font-bold'
          : 'bg-soft-cream text-dark-espresso border-antique-gold/50 font-semibold'
      } ${className}`}
    >
      <div className="flex items-center gap-2.5 text-sm">
        <ClockIcon size={18} className="shrink-0 text-rust-brown" />
        <span>{isStale ? t('sseStale') : t('sseReconnecting')}</span>
      </div>
      {onRefresh ? (
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg bg-burnt-brown px-3 py-1.5 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover"
        >
          <RefreshIcon size={14} />
          <span>{t('refresh')}</span>
        </button>
      ) : null}
    </div>
  );
}

export interface SkeletonCardProps {
  lines?: number;
  className?: string;
}

export function SkeletonCard({ lines = 3, className = '' }: SkeletonCardProps) {
  return (
    <div
      aria-hidden="true"
      className={`rounded-[10px] border border-antique-gold/30 bg-crisp-white p-4 shadow-[var(--shadow-warm)] ${className}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="h-5 w-1/3 animate-pulse rounded bg-warm-ivory" />
        <div className="h-5 w-16 animate-pulse rounded-full bg-soft-cream" />
      </div>
      <div className="mt-3 space-y-2">
        {Array.from({ length: lines }).map((_, idx) => (
          <div
            key={idx}
            className={`h-3.5 animate-pulse rounded bg-warm-ivory ${
              idx === lines - 1 ? 'w-2/3' : 'w-full'
            }`}
          />
        ))}
      </div>
    </div>
  );
}

export interface EmptyStateProps {
  title?: string;
  description?: string;
  icon?: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

export function EmptyState({
  title,
  description,
  icon,
  actionLabel,
  onAction,
  className = '',
}: EmptyStateProps) {
  const { t } = useI18n();

  return (
    <div
      className={`rounded-[10px] border border-antique-gold/35 bg-crisp-white px-6 py-8 text-center shadow-[var(--shadow-warm)] ${className}`}
    >
      <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-full bg-soft-cream text-rust-brown">
        {icon ?? <ClockIcon size={22} />}
      </div>
      <h2 className="m-0 text-base font-bold text-dark-espresso">
        {title ?? t('emptyDefaultTitle')}
      </h2>
      <p className="mt-1.5 mb-0 text-sm text-muted-ink">
        {description ?? t('emptyDefaultBody')}
      </p>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 inline-flex min-h-11 items-center justify-center rounded-lg bg-burnt-brown px-4 py-2 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

export interface ErrorBannerProps {
  message: string;
  code?: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export function ErrorBanner({
  message,
  code,
  onRetry,
  retryLabel,
  className = '',
}: ErrorBannerProps) {
  const { t } = useI18n();

  return (
    <div
      role="alert"
      className={`rounded-[10px] border-2 border-non-veg-red bg-danger-soft px-4 py-3 text-dark-espresso ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangleIcon size={18} className="mt-0.5 shrink-0 text-non-veg-red" />
          <div className="text-sm">
            <p className="m-0 font-bold text-non-veg-red">
              {t('errorPrefix')}
              {code ? (
                <span className="ml-2 inline-block rounded bg-non-veg-red px-1.5 py-0.5 font-mono text-[11px] font-bold text-crisp-white tabular-nums">
                  {code}
                </span>
              ) : null}
            </p>
            <p className="mt-1 mb-0 font-medium text-dark-espresso">{message}</p>
          </div>
        </div>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg bg-non-veg-red px-3 py-1.5 text-xs font-bold text-crisp-white hover:opacity-95"
          >
            <RefreshIcon size={14} />
            <span>{retryLabel ?? t('retry')}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
