export type FundamentalMetric = 'pl' | 'pvp' | 'roe' | 'dividendYield' | 'netDebtToEbitda';

export function formatRatio(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

export function formatPercentValue(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value)
    ? '—'
    : `${(value * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
}

export function getMetricColorClass(
  metric: FundamentalMetric,
  value: number | null | undefined,
): string {
  if (value == null || !Number.isFinite(value)) return 'text-muted-foreground';

  if (metric === 'pl') {
    if (value <= 0) return 'text-muted-foreground';
    if (value <= 10) return 'text-green-600 dark:text-green-400';
    if (value <= 15) return 'text-lime-600 dark:text-lime-400';
    if (value <= 25) return 'text-yellow-600 dark:text-yellow-400';
    if (value <= 35) return 'text-orange-600 dark:text-orange-400';
    return 'text-red-600 dark:text-red-400';
  }

  if (metric === 'pvp') {
    if (value <= 1) return 'text-green-600 dark:text-green-400';
    if (value <= 2) return 'text-lime-600 dark:text-lime-400';
    if (value <= 4) return 'text-yellow-600 dark:text-yellow-400';
    if (value <= 8) return 'text-orange-600 dark:text-orange-400';
    return 'text-red-600 dark:text-red-400';
  }

  if (metric === 'roe') {
    if (value <= 0) return 'text-red-600 dark:text-red-400';
    if (value < 0.05) return 'text-orange-600 dark:text-orange-400';
    if (value < 0.1) return 'text-yellow-600 dark:text-yellow-400';
    if (value < 0.15) return 'text-lime-600 dark:text-lime-400';
    return 'text-green-600 dark:text-green-400';
  }

  if (metric === 'netDebtToEbitda') {
    if (value <= 2) return 'text-green-600 dark:text-green-400';
    if (value <= 2.5) return 'text-lime-600 dark:text-lime-400';
    if (value <= 3.5) return 'text-yellow-600 dark:text-yellow-400';
    if (value <= 4) return 'text-orange-600 dark:text-orange-400';
    return 'text-red-600 dark:text-red-400';
  }

  if (value >= 6) return 'text-green-600 dark:text-green-400';
  if (value >= 4) return 'text-lime-600 dark:text-lime-400';
  if (value >= 2) return 'text-yellow-600 dark:text-yellow-400';
  if (value >= 1) return 'text-orange-600 dark:text-orange-400';
  return 'text-red-600 dark:text-red-400';
}

export function profitColorClass(value: number | null): string {
  if (value === null) return 'text-muted-foreground';
  if (value > 0) return 'text-green-600 dark:text-green-400';
  if (value < 0) return 'text-red-600 dark:text-red-400';
  return 'text-foreground';
}
