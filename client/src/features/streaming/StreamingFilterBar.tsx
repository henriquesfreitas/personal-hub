import React from 'react';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import type { AppLanguage } from '@/i18n/language';
import { streamingCopy } from '@/i18n/streaming';
import type {
  StreamingMediaType,
  StreamingPlatform,
  StreamingSortBy,
  StreamingView,
  StreamingViewedFilter,
} from '@/types/streaming';

const MIN_VOTE_OPTIONS = [0, 500, 1000, 5000, 10000] as const;

interface StreamingFilterBarProps {
  language: AppLanguage;
  activeView: StreamingView;
  searchText: string;
  platform: 'ALL' | StreamingPlatform;
  mediaType: 'ALL' | StreamingMediaType;
  viewed: StreamingViewedFilter;
  sortBy: StreamingSortBy;
  minVotes: number;
  genre: string;
  availableGenres: readonly string[];
  watchlistOnly: boolean;
  availableOnly: boolean;
  onSearchTextChange: (value: string) => void;
  onPlatformChange: (value: 'ALL' | StreamingPlatform) => void;
  onMediaTypeChange: (value: 'ALL' | StreamingMediaType) => void;
  onViewedChange: (value: StreamingViewedFilter) => void;
  onSortByChange: (value: StreamingSortBy) => void;
  onMinVotesChange: (value: number) => void;
  onGenreChange: (value: string) => void;
  onWatchlistOnlyChange: (value: boolean) => void;
  onAvailableOnlyChange: (value: boolean) => void;
}

export function StreamingFilterBar({
  language,
  activeView,
  searchText,
  platform,
  mediaType,
  viewed,
  sortBy,
  minVotes,
  genre,
  availableGenres,
  watchlistOnly,
  availableOnly,
  onSearchTextChange,
  onPlatformChange,
  onMediaTypeChange,
  onViewedChange,
  onSortByChange,
  onMinVotesChange,
  onGenreChange,
  onWatchlistOnlyChange,
  onAvailableOnlyChange,
}: StreamingFilterBarProps): React.JSX.Element {
  const copy = streamingCopy[language];

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-xs">
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-6">
        <div className="relative md:col-span-2 lg:col-span-2">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={searchText}
            onChange={(event) => {
              onSearchTextChange(event.target.value);
            }}
            placeholder={copy.filters.searchPlaceholder}
            aria-label={copy.filters.searchPlaceholder}
            className="pl-9"
          />
        </div>

        <select
          aria-label={copy.filters.platformLabel}
          value={platform}
          onChange={(event) => {
            onPlatformChange(event.target.value as 'ALL' | StreamingPlatform);
          }}
          className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="ALL">{copy.filters.platformAll}</option>
          <option value="HBO_MAX">HBO Max</option>
          <option value="GLOBOPLAY">Globoplay</option>
        </select>

        <select
          aria-label={copy.filters.mediaTypeLabel}
          value={mediaType}
          onChange={(event) => {
            onMediaTypeChange(event.target.value as 'ALL' | StreamingMediaType);
          }}
          className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="ALL">{copy.filters.mediaTypeAll}</option>
          <option value="MOVIE">{copy.filters.mediaTypeMovie}</option>
          <option value="SERIES">{copy.filters.mediaTypeSeries}</option>
          <option value="NOVELA">{copy.filters.mediaTypeNovela}</option>
        </select>

        <select
          aria-label={copy.filters.viewedLabel}
          value={viewed}
          onChange={(event) => {
            onViewedChange(event.target.value as StreamingViewedFilter);
          }}
          className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="UNVIEWED">{copy.filters.viewedUnviewed}</option>
          <option value="VIEWED">{copy.filters.viewedViewed}</option>
          <option value="ALL">{copy.filters.viewedAll}</option>
        </select>

        <select
          aria-label={copy.filters.sortLabel}
          value={sortBy}
          onChange={(event) => {
            onSortByChange(event.target.value as StreamingSortBy);
          }}
          className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="RATING_DESC">{copy.filters.sortRating}</option>
          <option value="VOTES_DESC">{copy.filters.sortVotes}</option>
          <option value="YEAR_DESC">{copy.filters.sortYear}</option>
          <option value="TITLE_ASC">{copy.filters.sortTitle}</option>
          {activeView === 'WATCHLIST' && (
            <option value="WATCHLIST_POS">{copy.filters.sortWatchlistPos}</option>
          )}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
        {activeView === 'CATALOG' && (
          <label className="inline-flex items-center gap-2 font-medium text-muted-foreground">
            <span>{copy.filters.minVotesLabel}</span>
            <select
              aria-label={copy.filters.minVotesLabel}
              value={minVotes}
              onChange={(event) => {
                onMinVotesChange(Number(event.target.value));
              }}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
            >
              {MIN_VOTE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option === 0
                    ? copy.filters.minVotesAny
                    : `${option.toLocaleString(language === 'pt' ? 'pt-BR' : 'en-US')}+`}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="inline-flex items-center gap-2 font-medium text-muted-foreground">
          <span>{copy.filters.genreLabel}</span>
          <select
            aria-label={copy.filters.genreLabel}
            value={genre}
            onChange={(event) => {
              onGenreChange(event.target.value);
            }}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
          >
            <option value="ALL">{copy.filters.genreAll}</option>
            {availableGenres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>

        {activeView === 'CATALOG' ? (
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border bg-muted/40 px-3 py-1.5 font-medium text-foreground">
            <input
              type="checkbox"
              checked={watchlistOnly}
              onChange={(event) => {
                onWatchlistOnlyChange(event.target.checked);
              }}
              className="h-3.5 w-3.5 accent-amber-500"
            />
            <span>{copy.filters.inWatchlistOnly}</span>
          </label>
        ) : (
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border bg-muted/40 px-3 py-1.5 font-medium text-foreground">
            <input
              type="checkbox"
              checked={availableOnly}
              onChange={(event) => {
                onAvailableOnlyChange(event.target.checked);
              }}
              className="h-3.5 w-3.5 accent-primary"
            />
            <span>{copy.filters.availableOnly}</span>
          </label>
        )}
      </div>
    </section>
  );
}
