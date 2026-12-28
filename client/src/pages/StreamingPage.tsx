import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Film,
  History,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StreamingTitleCard } from '@/components/StreamingTitleCard';
import { StreamingWatchlistDialog } from '@/components/StreamingWatchlistDialog';
import { StreamingSyncLogsDialog } from '@/components/StreamingSyncLogsDialog';
import { StreamingWatchlistNotificationsBanner } from '@/components/StreamingWatchlistNotificationsBanner';
import {
  useDismissWatchlistNotifications,
  useImportWatchlistCsv,
  useInfiniteStreamingTitles,
  useStreamingRuns,
  useTriggerStreamingSync,
  useUpdateStreamingConfig,
  useUpdateStreamingTitle,
} from '@/hooks/useStreaming';
import { useLanguage } from '@/contexts/language-context';
import { streamingCopy } from '@/i18n/streaming';
import type {
  StreamingMediaType,
  StreamingPlatform,
  StreamingSortBy,
  StreamingView,
  StreamingViewedFilter,
  UpdateStreamingConfigPayload,
  UpdateStreamingTitlePayload,
  WatchlistCsvImportResult,
} from '@/types/streaming';

const MIN_VOTE_OPTIONS = [0, 500, 1000, 5000, 10000] as const;

export function StreamingPage(): React.JSX.Element {
  const { language } = useLanguage();
  const [activeView, setActiveView] = useState<StreamingView>('CATALOG');
  const [platform, setPlatform] = useState<'ALL' | StreamingPlatform>('ALL');
  const [mediaType, setMediaType] = useState<'ALL' | StreamingMediaType>('ALL');
  const [viewed, setViewed] = useState<StreamingViewedFilter>('UNVIEWED');
  const [minVotes, setMinVotes] = useState<number>(1000);
  const [watchlistOnly, setWatchlistOnly] = useState(false);
  const [availableOnly, setAvailableOnly] = useState(false);
  const [genre, setGenre] = useState('ALL');
  const [sortBy, setSortBy] = useState<StreamingSortBy>('RATING_DESC');
  const [searchText, setSearchText] = useState('');

  const [watchlistDialogOpen, setWatchlistDialogOpen] = useState(false);
  const [logsDialogOpen, setLogsDialogOpen] = useState(false);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const toastedNotificationIdsRef = useRef<Set<string>>(new Set());

  const copy = streamingCopy[language];

  const handleRunCompleted = useCallback(
    (status: string) => {
      if (status === 'SUCCESS') toast.success(copy.syncFinishedSuccess);
      else if (status === 'PARTIAL') toast.warning(copy.syncFinishedPartial);
      else if (status === 'FAILED') toast.error(copy.syncFinishedFailed);
    },
    [copy.syncFinishedFailed, copy.syncFinishedPartial, copy.syncFinishedSuccess],
  );

  const queryFilters = useMemo(() => {
    const trimmedSearch = searchText.trim();
    return {
      view: activeView,
      platform,
      mediaType,
      viewed,
      ...(activeView === 'CATALOG' && watchlistOnly ? { watchlistOnly: true } : {}),
      ...(activeView === 'WATCHLIST' && availableOnly ? { availableOnly: true } : {}),
      ...(activeView === 'CATALOG' && minVotes > 0 ? { minVotes } : {}),
      ...(genre !== 'ALL' ? { genre } : {}),
      ...(trimmedSearch ? { search: trimmedSearch } : {}),
      sortBy,
      pageSize: 48,
    };
  }, [activeView, availableOnly, genre, mediaType, minVotes, platform, searchText, sortBy, viewed, watchlistOnly]);

  const {
    data,
    isLoading,
    isError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteStreamingTitles(queryFilters);
  const { data: runsData } = useStreamingRuns(handleRunCompleted);
  const updateTitleMutation = useUpdateStreamingTitle();
  const updateConfigMutation = useUpdateStreamingConfig();
  const triggerSyncMutation = useTriggerStreamingSync();
  const importCsvMutation = useImportWatchlistCsv();
  const dismissNotificationsMutation = useDismissWatchlistNotifications();

  const firstPage = data?.pages[0];
  const runs = runsData?.runs ?? [];
  const latestRun = runs[0] ?? null;
  const isSyncRunning =
    Boolean(firstPage?.activeRun) ||
    runs.some((run) => run.status === 'RUNNING') ||
    triggerSyncMutation.isPending;

  const counts = firstPage?.counts ?? {
    catalogTotal: 0,
    catalogUnviewed: 0,
    catalogViewed: 0,
    hboMaxCount: 0,
    globoplayCount: 0,
    watchlistTotal: 0,
    watchlistAvailable: 0,
    watchlistUnviewed: 0,
  };
  const totalCount = firstPage?.pagination.total ?? 0;
  const items = useMemo(() => {
    const seen = new Set<string>();
    const merged = [];
    for (const loadedPage of data?.pages ?? []) {
      for (const item of loadedPage.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push(item);
        }
      }
    }
    return merged;
  }, [data?.pages]);
  const availableGenres = firstPage?.availableGenres ?? [];
  const config = firstPage?.config ?? null;
  const unreadWatchlistNotifications = useMemo(
    () => firstPage?.unreadWatchlistNotifications ?? [],
    [firstPage?.unreadWatchlistNotifications],
  );

  // Fire a toast notification when the module opens (or sync discovers new titles)
  // for any unread watchlist title newly available on HBO Max / Globoplay.
  useEffect(() => {
    const unseenForToast = unreadWatchlistNotifications.filter(
      (item) => !toastedNotificationIdsRef.current.has(item.id),
    );
    if (unseenForToast.length === 0) return;

    for (const item of unseenForToast) {
      toastedNotificationIdsRef.current.add(item.id);
    }

    const preview = unseenForToast
      .slice(0, 3)
      .map((item) => {
        const displayTitle =
          item.originalTitle && item.originalTitle.toLowerCase() !== item.title.toLowerCase()
            ? item.originalTitle
            : item.title;
        const platforms = item.platforms
          .map((p) => (p === 'HBO_MAX' ? copy.card.hboMax : copy.card.globoplay))
          .join(' / ');
        return `${displayTitle} (${platforms})`;
      })
      .join(', ');
    const overflow =
      unseenForToast.length > 3
        ? ` ${copy.notifications.toastMore(unseenForToast.length - 3)}`
        : '';

    toast.info(copy.notifications.toastTitle(unseenForToast.length), {
      description: `${preview}${overflow}`,
      duration: 8000,
    });
  }, [copy.card.globoplay, copy.card.hboMax, copy.notifications, unreadWatchlistNotifications]);

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || !hasNextPage || isFetchingNextPage) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage();
        }
      },
      { rootMargin: '400px 0px' },
    );

    observer.observe(sentinel);
    return () => {
      observer.disconnect();
    };
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, items.length]);

  function handleViewChange(nextView: StreamingView): void {
    setActiveView(nextView);
    if (nextView === 'WATCHLIST' && sortBy === 'RATING_DESC') {
      setSortBy('WATCHLIST_POS');
    } else if (nextView === 'CATALOG' && sortBy === 'WATCHLIST_POS') {
      setSortBy('RATING_DESC');
    }
  }

  async function handleTriggerSync(scope: 'ALL' | 'WATCHLIST' = 'ALL'): Promise<void> {
    try {
      await triggerSyncMutation.mutateAsync(scope);
      toast.success(copy.syncStartedToast);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : '';
      if (msg.toLowerCase().includes('already in progress')) {
        toast.info(copy.syncAlreadyRunning);
      } else {
        toast.error(copy.syncStartError);
      }
    }
  }

  async function handleUpdateTitle(id: string, payload: UpdateStreamingTitlePayload): Promise<void> {
    try {
      await updateTitleMutation.mutateAsync({ id, payload });
      toast.success(copy.updatedToast);
    } catch {
      toast.error(copy.updateError);
    }
  }

  async function handleSaveConfig(payload: UpdateStreamingConfigPayload): Promise<void> {
    await updateConfigMutation.mutateAsync(payload);
  }

  async function handleImportCsv(
    csvText: string,
    lookupAvailability: boolean,
  ): Promise<WatchlistCsvImportResult> {
    return importCsvMutation.mutateAsync({ csvText, lookupAvailability });
  }

  async function handleDismissNotifications(titleIds?: string[]): Promise<void> {
    try {
      await dismissNotificationsMutation.mutateAsync(titleIds);
    } catch {
      toast.error(copy.notifications.dismissError);
    }
  }

  function handleViewNotificationsInWatchlist(): void {
    setActiveView('WATCHLIST');
    setAvailableOnly(true);
    setViewed('UNVIEWED');
    setPlatform('ALL');
    setMediaType('ALL');
    setGenre('ALL');
    setSearchText('');
    setSortBy('WATCHLIST_POS');
  }

  const hasLatestRunIssue =
    latestRun !== null && (latestRun.status === 'PARTIAL' || latestRun.status === 'FAILED');

  return (
    <div className="min-h-screen bg-background text-foreground">
      <AppHeader activePage="streaming" containerVariant="wide" />

      <main className="mx-auto w-full max-w-[1720px] space-y-5 px-3 py-5 sm:px-4">
        {/* Heading & Actions */}
        <section className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Film aria-hidden="true" className="h-6 w-6 text-primary" />
              <h2 className="text-2xl font-bold tracking-tight">{copy.pageTitle}</h2>
            </div>
            <p className="max-w-3xl text-sm text-muted-foreground">{copy.pageSubtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setWatchlistDialogOpen(true);
              }}
              className="gap-1.5"
            >
              <Settings2 aria-hidden="true" className="h-4 w-4" />
              <span>{copy.watchlistSettingsButton}</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setLogsDialogOpen(true);
              }}
              className="relative gap-1.5"
            >
              <History aria-hidden="true" className="h-4 w-4" />
              <span>{copy.syncLogsButton}</span>
              {hasLatestRunIssue && (
                <span
                  aria-label="Warning"
                  className="h-2 w-2 rounded-full bg-amber-500"
                />
              )}
            </Button>

            <Button
              type="button"
              disabled={isSyncRunning}
              onClick={() => void handleTriggerSync('ALL')}
              className="gap-1.5"
            >
              {isSyncRunning ? (
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw aria-hidden="true" className="h-4 w-4" />
              )}
              <span>{isSyncRunning ? copy.syncing : copy.syncNow}</span>
            </Button>
          </div>
        </section>

        {/* Unread Watchlist Availability Notification Banner */}
        <StreamingWatchlistNotificationsBanner
          notifications={unreadWatchlistNotifications}
          language={language}
          isDismissing={dismissNotificationsMutation.isPending}
          isUpdatingTitle={updateTitleMutation.isPending}
          onDismissOne={(id) => void handleDismissNotifications([id])}
          onDismissAll={() => void handleDismissNotifications()}
          onMarkViewed={(id) => void handleUpdateTitle(id, { isViewed: true })}
          onViewInWatchlist={handleViewNotificationsInWatchlist}
        />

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
              handleViewChange('CATALOG');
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
              handleViewChange('WATCHLIST');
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
            {unreadWatchlistNotifications.length > 0 && (
              <span
                aria-label={copy.notifications.bannerTitle(unreadWatchlistNotifications.length)}
                className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-950"
              >
                +{unreadWatchlistNotifications.length}
              </span>
            )}
          </button>
        </div>

        {/* BLOCKED Banner on Watchlist Tab */}
        {activeView === 'WATCHLIST' && config?.lastWatchlistSyncStatus === 'BLOCKED' && (
          <div className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-sm text-amber-900 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <ShieldAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
              <p>{copy.watchlistBlockedBanner}</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setWatchlistDialogOpen(true);
              }}
              className="shrink-0 gap-1.5 border-amber-500/50"
            >
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{copy.openCsvImport}</span>
            </Button>
          </div>
        )}

        {/* Filter Bar */}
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
                  setSearchText(event.target.value);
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
                setPlatform(event.target.value as 'ALL' | StreamingPlatform);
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
                setMediaType(event.target.value as 'ALL' | StreamingMediaType);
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
                setViewed(event.target.value as StreamingViewedFilter);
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
                setSortBy(event.target.value as StreamingSortBy);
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
                    setMinVotes(Number(event.target.value));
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
                  setGenre(event.target.value);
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
                    setWatchlistOnly(event.target.checked);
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
                    setAvailableOnly(event.target.checked);
                  }}
                  className="h-3.5 w-3.5 accent-primary"
                />
                <span>{copy.filters.availableOnly}</span>
              </label>
            )}
          </div>
        </section>

        {/* Results */}
        {isLoading ? (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-muted-foreground">
            <Loader2 aria-hidden="true" className="h-8 w-8 animate-spin" />
            <p className="text-sm">{copy.loading}</p>
          </div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 py-16 text-center">
            <AlertCircle aria-hidden="true" className="h-8 w-8 text-destructive" />
            <p className="text-sm font-medium text-destructive">{copy.loadError}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refetch()}
            >
              {copy.retry}
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/50 py-20 text-center">
            <Film aria-hidden="true" className="h-10 w-10 text-muted-foreground/50" />
            <h3 className="text-base font-semibold">
              {activeView === 'CATALOG' ? copy.emptyCatalogTitle : copy.emptyWatchlistTitle}
            </h3>
            <p className="max-w-md text-sm text-muted-foreground">
              {activeView === 'CATALOG' ? copy.emptyCatalogHint : copy.emptyWatchlistHint}
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8">
              {items.map((item) => (
                <StreamingTitleCard
                  key={item.id}
                  item={item}
                  language={language}
                  isUpdating={updateTitleMutation.isPending}
                  onUpdate={handleUpdateTitle}
                />
              ))}
            </div>

            <div
              ref={loadMoreRef}
              className="flex flex-col items-center justify-center gap-2 py-4 text-xs text-muted-foreground"
            >
              <span>
                {hasNextPage
                  ? copy.showingProgress(items.length, totalCount)
                  : copy.allTitlesLoaded(items.length)}
              </span>
              {isFetchingNextPage ? (
                <div className="inline-flex items-center gap-2 text-sm text-foreground">
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  <span>{copy.loadingMore}</span>
                </div>
              ) : hasNextPage ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void fetchNextPage()}
                >
                  {copy.loadMore}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </main>

      <StreamingWatchlistDialog
        open={watchlistDialogOpen}
        onOpenChange={setWatchlistDialogOpen}
        config={config}
        language={language}
        isSyncRunning={isSyncRunning}
        isSavingConfig={updateConfigMutation.isPending}
        isImportingCsv={importCsvMutation.isPending}
        onSaveConfig={handleSaveConfig}
        onSyncWatchlistUrl={() => handleTriggerSync('WATCHLIST')}
        onImportCsv={handleImportCsv}
      />

      <StreamingSyncLogsDialog
        open={logsDialogOpen}
        onOpenChange={setLogsDialogOpen}
        runs={runs}
        language={language}
      />
    </div>
  );
}
