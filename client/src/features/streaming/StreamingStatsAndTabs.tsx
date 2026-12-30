import React from 'react';
import { Bookmark, Film } from 'lucide-react';
import type { AppLanguage } from '@/i18n/language';
import { streamingCopy } from '@/i18n/streaming';
import type { StreamingCounts, StreamingView } from '@/types/streaming';

interface StreamingStatsAndTabsProps {
  language: AppLanguage;
  activeView: StreamingView;
  counts: StreamingCounts;
  unreadNotificationCount: number;
  onViewChange: (nextView: StreamingView) => void;
}

export function StreamingStatsAndTabs({
  language,
  activeView,
  counts,
  unreadNotificationCount,
  onViewChange,
}: StreamingStatsAndTabsProps): React.JSX.Element {
  const copy = streamingCopy[language];

  return (
    <>
      {/* Summary Stats Strip */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <p className="text-xs font-medium text-muted-foreground">{copy.stats.catalogTotal}</p>
          <p className="mt-1 text-2xl font-bold">{counts.catalogTotal}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <p className="text-xs font-medium text-muted-foreground">{copy.stats.catalogUnviewed}</p>
          <p className="mt-1 text-2xl font-bold text-primary">{counts.catalogUnviewed}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <p className="text-xs font-medium text-muted-foreground">{copy.stats.hboMax}</p>
          <p className="mt-1 text-2xl font-bold text-violet-600 dark:text-violet-400">
            {counts.hboMaxCount}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
          <p className="text-xs font-medium text-muted-foreground">{copy.stats.globoplay}</p>
          <p className="mt-1 text-2xl font-bold text-orange-600 dark:text-orange-400">
            {counts.globoplayCount}
          </p>
        </div>
        <div className="col-span-2 rounded-xl border border-border bg-card p-3 shadow-xs sm:col-span-4 lg:col-span-1">
          <p className="text-xs font-medium text-muted-foreground">{copy.stats.watchlistTotal}</p>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-amber-600 dark:text-amber-400">
              {counts.watchlistTotal}
            </span>
            <span className="text-xs text-muted-foreground">
              {copy.stats.watchlistAvailable(counts.watchlistAvailable)}
            </span>
          </div>
        </div>
      </section>

      {/* Primary Tabs */}
      <div
        role="tablist"
        aria-label={copy.pageTitle}
        className="inline-flex flex-wrap gap-1 rounded-xl border border-border bg-muted/60 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'CATALOG'}
          onClick={() => {
            onViewChange('CATALOG');
          }}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
            activeView === 'CATALOG'
              ? 'bg-card text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Film aria-hidden="true" className="h-4 w-4" />
          <span>{copy.tabs.CATALOG}</span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{counts.catalogTotal}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'WATCHLIST'}
          onClick={() => {
            onViewChange('WATCHLIST');
          }}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
            activeView === 'WATCHLIST'
              ? 'bg-card text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Bookmark aria-hidden="true" className="h-4 w-4" />
          <span>{copy.tabs.WATCHLIST}</span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{counts.watchlistTotal}</span>
          {unreadNotificationCount > 0 && (
            <span
              aria-label={copy.notifications.bannerTitle(unreadNotificationCount)}
              className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-950"
            >
              +{unreadNotificationCount}
            </span>
          )}
        </button>
      </div>
    </>
  );
}
