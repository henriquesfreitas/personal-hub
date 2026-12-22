/** Returns YYYY-MM-DD in America/Sao_Paulo timezone. */
export function getTodaySaoPauloIso(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/** Formats a Date as Brazilian short date + time in America/Sao_Paulo timezone. */
export function formatBrasiliaTimestamp(date: Date = new Date()): string {
  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

/** Formats a UTC `@db.Date` value as DD/MM/YYYY for Portuguese alerts. */
export function formatDatePtBr(date: Date | null): string | null {
  if (!date) return null;
  const iso = date.toISOString().slice(0, 10);
  const [year, month, day] = iso.split('-');
  return day && month && year ? `${day}/${month}/${year}` : iso;
}

/** Converts a YYYY-MM-DD string to UTC midnight for `@db.Date` columns using T00:00:00.000Z. */
export function isoDateToUtcMidnight(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

export function isoDateToUtcMidnightOrNull(iso: string | null): Date | null {
  if (!iso) return null;
  const parsed = isoDateToUtcMidnight(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Converts a YYYY-MM-DD string to UTC noon for `@db.Date` columns avoiding timezone drift. */
export function isoDateToUtcNoon(iso: string): Date {
  return new Date(`${iso}T12:00:00.000Z`);
}

export function isoDateToUtcNoonOrNull(iso: string | null): Date | null {
  if (!iso) return null;
  const parsed = isoDateToUtcNoon(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
