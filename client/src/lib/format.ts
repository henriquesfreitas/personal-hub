import type { AppLanguage } from '@/i18n/language';

const BRL_FORMATTERS: Record<AppLanguage, Intl.NumberFormat> = {
  pt: new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }),
  en: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'BRL' }),
};

function resolveLocale(language: AppLanguage): string {
  return language === 'pt' ? 'pt-BR' : 'en-US';
}

/**
 * Formats a numeric value as BRL currency using the active UI locale.
 * Defaults to `'pt'` (`pt-BR`) for investment views that always display Brazilian notation.
 */
export function formatCurrency(value: number, language: AppLanguage = 'pt'): string {
  return BRL_FORMATTERS[language].format(value);
}

/**
 * Formats a nullable numeric value as BRL currency, returning `fallback` when null or non-finite.
 */
export function formatNullableCurrency(
  value: number | null | undefined,
  language: AppLanguage = 'pt',
  fallback = '—',
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  return formatCurrency(value, language);
}

/**
 * Formats a BRL value with an explicit leading `+` or `−` sign for deltas.
 */
export function formatSignedCurrency(value: number, language: AppLanguage = 'pt'): string {
  if (value === 0) return formatCurrency(0, language);
  return `${value > 0 ? '+' : '−'}${formatCurrency(Math.abs(value), language)}`;
}

/**
 * Formats a numeric value as a signed percentage string (e.g. `+1.25%` or `-0.50%`).
 */
export function formatPercent(value: number, decimals = 2): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(decimals)}%`;
}

/**
 * Formats an ISO timestamp or date string using the given locale.
 * Returns `''` when input is null, empty, or invalid unless `fallback` is specified.
 */
export function formatDate(
  iso: string | null | undefined,
  language: AppLanguage = 'pt',
  options: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric' },
  fallback = '',
): string {
  if (!iso) return fallback;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return fallback;
  return new Intl.DateTimeFormat(resolveLocale(language), options).format(date);
}

/**
 * Formats a date-only `"YYYY-MM-DD"` (or ISO timestamp starting with `"YYYY-MM-DD"`)
 * at local noon (`T12:00:00`) to avoid UTC off-by-one shifts in negative timezones.
 */
export function formatDateOnly(
  isoDate: string | null | undefined,
  language: AppLanguage = 'pt',
  options: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric' },
  fallback = '',
): string {
  if (!isoDate) return fallback;
  const datePart = isoDate.slice(0, 10);
  const date = new Date(`${datePart}T12:00:00`);
  if (Number.isNaN(date.getTime())) return fallback || datePart;
  return new Intl.DateTimeFormat(resolveLocale(language), options).format(date);
}

/**
 * Formats an ISO timestamp as date + time using the active UI locale.
 */
export function formatDateTime(
  iso: string | null | undefined,
  language: AppLanguage = 'pt',
  options: Intl.DateTimeFormatOptions = { dateStyle: 'short', timeStyle: 'short' },
  fallback = '',
): string {
  if (!iso) return fallback;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return fallback;
  return new Intl.DateTimeFormat(resolveLocale(language), options).format(date);
}

/**
 * Formats a duration in milliseconds as `123ms` or `1.2s`.
 */
export function formatDuration(durationMs: number): string {
  if (durationMs < 1_000) return `${String(durationMs)}ms`;
  return `${(durationMs / 1_000).toFixed(1)}s`;
}
