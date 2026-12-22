/** Strips diacritics and lowercases text for accent-insensitive search/matching. */
export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Strips diacritics, lowercases, collapses whitespace, and trims for search matching. */
export function normalizeSearchText(value: string): string {
  return normalizeText(value).replace(/\s+/g, ' ').trim();
}

/** Escapes HTML special characters for safe interpolation inside email templates. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

interface DecimalLike {
  toNumber(): number;
}

/** Safely converts Prisma Decimal, number, or numeric string to a finite number or null. */
export function toNumberOrNull(
  value: DecimalLike | number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === 'object' && typeof value.toNumber === 'function') {
    const num = value.toNumber();
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

/** Converts a nullable Date to its ISO string representation or null. */
export function toIsoOrNull(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

/** Formats a numeric BRL amount using pt-BR currency formatting. */
export function formatCurrencyBrl(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
