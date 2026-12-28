import React, { useState } from 'react';
import {
  BellRing,
  CheckCheck,
  CheckCircle2,
  ExternalLink,
  Star,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { streamingCopy, type StreamingLanguage } from '@/i18n/streaming';
import { safeHttpUrl } from '@/lib/safe-url';
import type { StreamingTitleItem } from '@/types/streaming';

const INITIAL_VISIBLE_COUNT = 6;

export interface StreamingWatchlistNotificationsBannerProps {
  notifications: StreamingTitleItem[];
  language: StreamingLanguage;
  isDismissing: boolean;
  isUpdatingTitle: boolean;
  onDismissOne: (id: string) => void;
  onDismissAll: () => void;
  onMarkViewed: (id: string) => void;
  onViewInWatchlist: () => void;
}

function formatDisplayTitle(item: Pick<StreamingTitleItem, 'title' | 'originalTitle'>): string {
  const ptTitle = item.title.trim();
  const origTitle = item.originalTitle?.trim() ?? '';
  if (origTitle && origTitle.toLowerCase() !== ptTitle.toLowerCase()) {
    return `${origTitle} (${ptTitle})`;
  }
  return ptTitle;
}

export function StreamingWatchlistNotificationsBanner({
  notifications,
  language,
  isDismissing,
  isUpdatingTitle,
  onDismissOne,
  onDismissAll,
  onMarkViewed,
  onViewInWatchlist,
}: StreamingWatchlistNotificationsBannerProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false);

  if (notifications.length === 0) {
    return null;
  }

  const copy = streamingCopy[language].notifications;
  const cardCopy = streamingCopy[language].card;
  const visibleItems = expanded ? notifications : notifications.slice(0, INITIAL_VISIBLE_COUNT);
  const hasOverflow = notifications.length > INITIAL_VISIBLE_COUNT;

  return (
    <section
      role="status"
      aria-label={copy.bannerAriaLabel}
      className="rounded-xl border border-amber-500/45 bg-amber-50/80 px-4 py-3.5 text-amber-950 shadow-sm dark:border-amber-500/35 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/20 text-amber-700 dark:text-amber-300"
          >
            <BellRing className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold">{copy.bannerTitle(notifications.length)}</p>
            <p className="mt-0.5 text-xs text-amber-900/80 dark:text-amber-200/80">
              {copy.bannerSubtitle}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onViewInWatchlist}>
            {copy.viewInWatchlist}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isDismissing}
            onClick={onDismissAll}
            className="gap-1.5 border-amber-600/35 bg-background/70 hover:bg-background dark:border-amber-400/30"
          >
            <CheckCheck aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{copy.dismissAll}</span>
          </Button>
        </div>
      </div>

      <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {visibleItems.map((item) => {
          const displayTitle = formatDisplayTitle(item);
          const hasHboMax = item.platforms.includes('HBO_MAX');
          const hasGloboplay = item.platforms.includes('GLOBOPLAY');
          const safeHboUrl = safeHttpUrl(item.hboMaxUrl);
          const safeGloboUrl = safeHttpUrl(item.globoplayUrl);

          return (
            <li
              key={item.id}
              className="flex items-start justify-between gap-2 rounded-lg border border-amber-600/25 bg-card/90 p-2.5 text-card-foreground shadow-2xs dark:border-amber-400/20"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-xs font-semibold leading-snug text-foreground" title={displayTitle}>
                    {displayTitle}
                  </span>
                  {item.releaseYear && (
                    <span className="text-[11px] text-muted-foreground">({item.releaseYear})</span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {item.imdbRating !== null && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-foreground">
                      <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                      {item.imdbRating.toFixed(1)}
                    </span>
                  )}

                  {hasHboMax &&
                    (safeHboUrl ? (
                      <a
                        href={safeHboUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-semibold text-white transition-colors hover:bg-violet-700"
                      >
                        <span>{cardCopy.hboMax}</span>
                        <ExternalLink aria-hidden="true" className="h-2.5 w-2.5" />
                      </a>
                    ) : (
                      <Badge className="bg-violet-600 px-2 py-0 text-[10px] text-white hover:bg-violet-600">
                        {cardCopy.hboMax}
                      </Badge>
                    ))}

                  {hasGloboplay &&
                    (safeGloboUrl ? (
                      <a
                        href={safeGloboUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-full bg-orange-600 px-2 py-0.5 text-[10px] font-semibold text-white transition-colors hover:bg-orange-700"
                      >
                        <span>{cardCopy.globoplay}</span>
                        <ExternalLink aria-hidden="true" className="h-2.5 w-2.5" />
                      </a>
                    ) : (
                      <Badge className="bg-orange-600 px-2 py-0 text-[10px] text-white hover:bg-orange-600">
                        {cardCopy.globoplay}
                      </Badge>
                    ))}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isUpdatingTitle}
                  onClick={() => {
                    onMarkViewed(item.id);
                  }}
                  title={copy.markViewed}
                  aria-label={`${copy.markViewed}: ${displayTitle}`}
                  className="h-7 w-7 p-0 text-emerald-700 hover:bg-emerald-500/15 hover:text-emerald-700 dark:text-emerald-400"
                >
                  <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isDismissing}
                  onClick={() => {
                    onDismissOne(item.id);
                  }}
                  title={copy.dismissOne}
                  aria-label={`${copy.dismissOne}: ${displayTitle}`}
                  className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      {hasOverflow && (
        <div className="mt-2.5">
          <button
            type="button"
            onClick={() => {
              setExpanded((prev) => !prev);
            }}
            className="text-xs font-semibold text-amber-900 underline-offset-2 hover:underline dark:text-amber-200"
          >
            {expanded ? copy.showLess : copy.showAll(notifications.length)}
          </button>
        </div>
      )}
    </section>
  );
}
