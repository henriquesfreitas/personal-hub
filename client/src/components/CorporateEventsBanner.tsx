import React from 'react';
import { BellRing, History, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { AppLanguage } from '@/i18n/language';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import { resolveClientActionGuidance } from '@/features/corporate-events/action-guidance';
import type { CorporateEventItem } from '@/types/corporate-event';

export interface CorporateEventsBannerProps {
  pendingEvents: CorporateEventItem[];
  isChecking: boolean;
  language: AppLanguage;
  onReviewAll: () => void;
  onSelectTicker: (investmentId: string) => void;
  onCheckNow: () => void;
  onOpenRunHistory: () => void;
}

export function CorporateEventsBanner({
  pendingEvents,
  isChecking,
  language,
  onReviewAll,
  onSelectTicker,
  onCheckNow,
  onOpenRunHistory,
}: CorporateEventsBannerProps): React.JSX.Element | null {
  if (pendingEvents.length === 0 && !isChecking) {
    return null;
  }

  const copy = corporateEventsCopy[language];

  const tickerCounts = new Map<
    string,
    { investmentId: string; ticker: string; count: number; hasHighSeverity: boolean }
  >();
  for (const event of pendingEvents) {
    const isHigh = resolveClientActionGuidance(event, language).severity === 'HIGH';
    const existing = tickerCounts.get(event.investmentId);
    if (existing) {
      existing.count += 1;
      if (isHigh) existing.hasHighSeverity = true;
    } else {
      tickerCounts.set(event.investmentId, {
        investmentId: event.investmentId,
        ticker: event.investment.ticker,
        count: 1,
        hasHighSeverity: isHigh,
      });
    }
  }
  const affectedTickers = Array.from(tickerCounts.values());

  return (
    <section
      aria-label={copy.headerAction}
      className="mb-6 rounded-xl border border-amber-500/40 bg-amber-50/75 px-4 py-3.5 text-amber-950 shadow-sm dark:border-amber-500/35 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/20 text-amber-700 dark:text-amber-300"
          >
            {isChecking ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <BellRing className="h-4 w-4" />
            )}
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold">
              {pendingEvents.length > 0 ? copy.bannerTitle(pendingEvents.length) : copy.bannerRunning}
            </p>
            {isChecking && pendingEvents.length > 0 && (
              <p className="mt-0.5 text-xs text-amber-800/90 dark:text-amber-200/80">
                {copy.bannerRunning}
              </p>
            )}
            {affectedTickers.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {affectedTickers.map((entry) => (
                  <button
                    key={entry.investmentId}
                    type="button"
                    title={entry.hasHighSeverity ? copy.bannerHighSeverityPillTitle : undefined}
                    onClick={() => {
                      onSelectTicker(entry.investmentId);
                    }}
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 ${
                      entry.hasHighSeverity
                        ? 'border-destructive/50 bg-destructive/10 text-destructive hover:bg-destructive/15 focus-visible:ring-destructive'
                        : 'border-amber-600/35 bg-white/80 text-amber-900 hover:bg-amber-100 focus-visible:ring-amber-600 dark:border-amber-400/30 dark:bg-amber-900/40 dark:text-amber-100 dark:hover:bg-amber-900/70'
                    }`}
                  >
                    {entry.hasHighSeverity && (
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full bg-destructive"
                      />
                    )}
                    <span>{entry.ticker}</span>
                    {entry.count > 1 && (
                      <span
                        className={`rounded-full px-1.5 text-[10px] ${
                          entry.hasHighSeverity ? 'bg-destructive/15' : 'bg-amber-600/20'
                        }`}
                      >
                        {entry.count}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {pendingEvents.length > 0 && (
            <Button type="button" size="sm" onClick={onReviewAll}>
              {copy.reviewSuggestions}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isChecking}
            onClick={onCheckNow}
          >
            {isChecking ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            )}
            {isChecking ? copy.checking : copy.checkNow}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onOpenRunHistory}>
            <History className="mr-1.5 h-3.5 w-3.5" />
            {copy.runHistory}
          </Button>
        </div>
      </div>
    </section>
  );
}
