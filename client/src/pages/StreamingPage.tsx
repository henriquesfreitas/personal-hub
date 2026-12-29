import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Film,
  History,
  Loader2,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { StreamingTitleCard } from '@/components/StreamingTitleCard';
import { StreamingWatchlistDialog } from '@/components/StreamingWatchlistDialog';
import { StreamingSyncLogsDialog } from '@/components/StreamingSyncLogsDialog';
import { StreamingWatchlistNotificationsBanner } from '@/components/StreamingWatchlistNotificationsBanner';
import { StreamingFilterBar } from '@/features/streaming/StreamingFilterBar';
import { StreamingStatsAndTabs } from '@/features/streaming/StreamingStatsAndTabs';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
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
  const debouncedSearchText = useDebouncedValue(searchText, 300);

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
    const trimmedSearch = debouncedSearchText.trim();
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
  }, [
    activeView,
    availableOnly,
    debouncedSearchText,
    genre,
    mediaType,
    minVotes,
    platform,
    sortBy,
    viewed,
    watchlistOnly,
  ]);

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
                <span aria-label="Warning" className="h-2 w-2 rounded-full bg-amber-500" />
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

        <StreamingStatsAndTabs
          language={language}
          activeView={activeView}
          counts={counts}
          unreadNotificationCount={unreadWatchlistNotifications.length}
          config={config}
          onViewChange={handleViewChange}
          onOpenWatchlistDialog={() => {
            setWatchlistDialogOpen(true);
          }}
        />

        <StreamingFilterBar
          language={language}
          activeView={activeView}
          searchText={searchText}
          platform={platform}
          mediaType={mediaType}
          viewed={viewed}
          sortBy={sortBy}
          minVotes={minVotes}
          genre={genre}
          availableGenres={availableGenres}
          watchlistOnly={watchlistOnly}
          availableOnly={availableOnly}
          onSearchTextChange={setSearchText}
          onPlatformChange={setPlatform}
          onMediaTypeChange={setMediaType}
          onViewedChange={setViewed}
          onSortByChange={setSortBy}
          onMinVotesChange={setMinVotes}
          onGenreChange={setGenre}
          onWatchlistOnlyChange={setWatchlistOnly}
          onAvailableOnlyChange={setAvailableOnly}
        />

        {isLoading ? (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-muted-foreground">
            <Loader2 aria-hidden="true" className="h-8 w-8 animate-spin" />
            <p className="text-sm">{copy.loading}</p>
          </div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 py-16 text-center">
            <AlertCircle aria-hidden="true" className="h-8 w-8 text-destructive" />
            <p className="text-sm font-medium text-destructive">{copy.loadError}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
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
