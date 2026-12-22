import React, { useState } from 'react';
import { BellRing, Info, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  useUpdateCorporateEventMonitoring,
  useUpdateInvestmentRecommendation,
  useUpdateInvestmentSector,
} from '@/hooks/useInvestments';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import { INVESTMENT_SECTORS } from '@/lib/investment-sectors';
import { getRecommendationColorClass } from '@/lib/recommendation';
import type { ArchivedInvestmentItem, InvestmentListItem } from '@/types/investment';

export function SectorEditor({
  investmentId,
  currentSector,
}: {
  investmentId: string;
  currentSector: string | null;
}): React.JSX.Element {
  const updateSector = useUpdateInvestmentSector();

  function handleChange(e: React.ChangeEvent<HTMLSelectElement>): void {
    const sector = e.target.value;
    if (!sector) return;
    updateSector.mutate(
      { id: investmentId, sector },
      {
        onSuccess: () => toast.success(`Sector updated to "${sector}"`),
        onError: (err: Error) => toast.error(err.message),
      },
    );
  }

  return (
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">Sector:</span>
      <select
        className="h-8 rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        defaultValue={currentSector ?? ''}
        onChange={handleChange}
        disabled={updateSector.isPending}
        aria-label="Investment sector"
      >
        <option value="" className="bg-background text-foreground">— not set —</option>
        {INVESTMENT_SECTORS.map((s) => (
          <option key={s} value={s} className="bg-background text-foreground">
            {s}
          </option>
        ))}
      </select>
    </div>
  );
}

export function RecommendationEditor({
  investmentId,
  recommendation,
}: {
  investmentId: string;
  recommendation: number | null;
}): React.JSX.Element {
  const updateRecommendation = useUpdateInvestmentRecommendation();
  const [selected, setSelected] = useState(recommendation?.toString() ?? '');

  function handleChange(e: React.ChangeEvent<HTMLSelectElement>): void {
    const value = e.target.value;
    const nextRecommendation = value ? Number(value) : null;
    const previous = selected;
    setSelected(value);
    updateRecommendation.mutate(
      { id: investmentId, recommendation: nextRecommendation },
      {
        onSuccess: () =>
          toast.success(
            nextRecommendation === null
              ? 'Ticker recommendation cleared'
              : `Ticker recommendation set to ${String(nextRecommendation)}/5`,
          ),
        onError: (err: Error) => {
          setSelected(previous);
          toast.error(err.message);
        },
      },
    );
  }

  return (
    <div className="flex items-center gap-2">
      <label htmlFor="ticker-recommendation" className="text-sm text-muted-foreground">
        Recommendation:
      </label>
      <select
        id="ticker-recommendation"
        className={`h-8 rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${getRecommendationColorClass(selected ? Number(selected) : null)}`}
        value={selected}
        onChange={handleChange}
        disabled={updateRecommendation.isPending}
        aria-label="Ticker recommendation"
      >
        <option value="" className="bg-background text-foreground">— not set —</option>
        <option value="1" className="bg-background text-foreground">1 — Lowest</option>
        <option value="2" className="bg-background text-foreground">2</option>
        <option value="3" className="bg-background text-foreground">3</option>
        <option value="4" className="bg-background text-foreground">4</option>
        <option value="5" className="bg-background text-foreground">5 — Best</option>
      </select>
    </div>
  );
}

export function CorporateEventsMonitoringRow({
  investment,
  pendingEventCount,
  onOpenCorporateEvents,
  language,
}: {
  investment: InvestmentListItem | ArchivedInvestmentItem;
  pendingEventCount: number;
  onOpenCorporateEvents?: ((investmentId: string) => void) | undefined;
  language: AppLanguage;
}): React.JSX.Element {
  const copy = corporateEventsCopy[language];
  const updateMonitoring = useUpdateCorporateEventMonitoring();
  const [optimisticMonitoring, setOptimisticMonitoring] = useState<{
    id: string;
    serverValue: boolean;
    value: boolean;
  } | null>(null);
  const checked =
    optimisticMonitoring &&
    optimisticMonitoring.id === investment.id &&
    optimisticMonitoring.serverValue === investment.monitorCorporateEvents
      ? optimisticMonitoring.value
      : investment.monitorCorporateEvents;

  const quantity = Number(investment.position.quantity);
  const targetBuyQty =
    investment.targetBuyQuantity !== null ? Number(investment.targetBuyQuantity) : 0;
  const isAutoOwned = quantity > 0;
  const isAutoPlannedBuy = !isAutoOwned && targetBuyQty > 0;

  function handleToggle(nextValue: boolean): void {
    setOptimisticMonitoring({
      id: investment.id,
      serverValue: investment.monitorCorporateEvents,
      value: nextValue,
    });
    updateMonitoring.mutate(
      { id: investment.id, monitorCorporateEvents: nextValue },
      {
        onSuccess: () => toast.success(copy.toasts.monitoringUpdated(nextValue)),
        onError: (err) => {
          setOptimisticMonitoring(null);
          toast.error(err.message);
        },
      },
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-muted-foreground">
          {copy.monitoring.sectionLabel}:
        </span>
        {isAutoOwned ? (
          <span className="rounded-full bg-green-500/15 px-2.5 py-0.5 text-xs font-medium text-green-700 dark:text-green-400">
            {copy.monitoring.autoOwned}
          </span>
        ) : isAutoPlannedBuy ? (
          <span className="rounded-full bg-blue-500/15 px-2.5 py-0.5 text-xs font-medium text-blue-700 dark:text-blue-300">
            {copy.monitoring.autoPlannedBuy}
          </span>
        ) : (
          <label
            className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium"
            title={copy.monitoring.followHelper}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={updateMonitoring.isPending}
              onChange={(e) => { handleToggle(e.target.checked); }}
              aria-label={copy.monitoring.followToggle}
            />
            <span>{copy.monitoring.followToggle}</span>
          </label>
        )}
      </div>

      {pendingEventCount > 0 && onOpenCorporateEvents && (
        <button
          type="button"
          onClick={() => { onOpenCorporateEvents(investment.id); }}
          className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-500/30 dark:text-amber-200"
        >
          <BellRing className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{copy.monitoring.pendingAlertsPill(pendingEventCount)}</span>
        </button>
      )}
    </div>
  );
}

export function DetailField({
  label,
  value,
  valueClassName = '',
  help,
}: {
  label: string;
  value: string;
  valueClassName?: string;
  help?: string;
}): React.JSX.Element {
  const [showHelp, setShowHelp] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const isHelpVisible = showHelp || isHovered;

  return (
    <div
      className="relative min-w-0"
      onMouseEnter={() => {
        if (help) setIsHovered(true);
      }}
      onMouseLeave={() => { setIsHovered(false); }}
    >
      <dt className="flex items-center gap-1 text-xs text-muted-foreground">
        {label}
        {help && (
          <button
            type="button"
            className="inline-flex h-4 w-4 items-center justify-center rounded-full text-muted-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`About ${label}`}
            aria-expanded={isHelpVisible}
            onClick={() => { setShowHelp((visible) => !visible); }}
          >
            <Info className="h-3 w-3" />
          </button>
        )}
      </dt>
      <dd className={`mt-0.5 break-words text-sm font-medium ${valueClassName}`}>{value}</dd>
      {isHelpVisible && help && (
        <div
          role="tooltip"
          className="absolute left-0 top-full z-30 mt-2 w-72 overflow-hidden rounded-xl border border-border/80 bg-popover text-popover-foreground shadow-xl ring-1 ring-black/5 sm:w-80"
        >
          <div className="flex items-center justify-between border-b bg-muted/50 px-3 py-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Indicator guide
            </span>
            <button
              type="button"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`Close ${label} guide`}
              onClick={() => {
                setShowHelp(false);
                setIsHovered(false);
              }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="px-3 py-3 text-xs font-normal leading-relaxed">{help}</p>
        </div>
      )}
    </div>
  );
}
