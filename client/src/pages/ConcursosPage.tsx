import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertCircle,
  GraduationCap,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConcursoCard } from '@/components/ConcursoCard';
import { ConcursoNotificationsBanner } from '@/components/ConcursoNotificationsBanner';
import { ConcursoSearchLogPanel } from '@/components/ConcursoSearchLogPanel';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import {
  useConcursoRuns,
  useConcursos,
  useDismissConcursoNotifications,
  useTriggerConcursoSearch,
  useUpdateConcurso,
} from '@/hooks/useConcursos';
import { useLanguage } from '@/contexts/language-context';
import { concursosCopy } from '@/i18n/concursos';
import type { ConcursoItem, ConcursoLocationScope, UpdateConcursoPayload } from '@/types/concurso';

type TabKey = 'ACTIVE' | 'OPEN' | 'UPCOMING' | 'CLOSED' | 'FAVORITES' | 'DISMISSED' | 'ALL';
const EMPTY_NOTIFICATIONS: ConcursoItem[] = [];

export function ConcursosPage(): React.JSX.Element {
  const { language } = useLanguage();
  const [activeTab, setActiveTab] = useState<TabKey>('ACTIVE');
  const [locationFilter, setLocationFilter] = useState<ConcursoLocationScope | 'ALL'>('ALL');
  const [searchText, setSearchText] = useState('');
  const debouncedSearchText = useDebouncedValue(searchText, 300);

  const copy = concursosCopy[language];

  const handleRunCompleted = useCallback(
    (status: string) => {
      if (status === 'SUCCESS') toast.success(copy.searchFinishedSuccess);
      else if (status === 'PARTIAL') toast.warning(copy.searchFinishedPartial);
      else if (status === 'FAILED') toast.error(copy.searchFinishedFailed);
    },
    [copy.searchFinishedFailed, copy.searchFinishedPartial, copy.searchFinishedSuccess],
  );

  const queryFilters = useMemo(() => {
    const trimmedSearch = debouncedSearchText.trim();
    return {
      status:
        activeTab === 'ACTIVE' ||
        activeTab === 'OPEN' ||
        activeTab === 'UPCOMING' ||
        activeTab === 'CLOSED'
          ? activeTab
          : ('ALL' as const),
      locationScope: locationFilter,
      includeDismissed: activeTab === 'DISMISSED',
      favoritesOnly: activeTab === 'FAVORITES',
      ...(trimmedSearch ? { search: trimmedSearch } : {}),
    };
  }, [activeTab, debouncedSearchText, locationFilter]);

  const {
    data: concursosData,
    isLoading,
    isError,
    refetch,
  } = useConcursos(queryFilters);
  const { data: runsData } = useConcursoRuns(handleRunCompleted);
  const updateMutation = useUpdateConcurso();
  const triggerMutation = useTriggerConcursoSearch();
  const dismissNotificationsMutation = useDismissConcursoNotifications();

  const unreadNotifications = concursosData?.unreadNotifications ?? EMPTY_NOTIFICATIONS;

  const runs = runsData?.runs ?? [];
  const isSearchRunning =
    Boolean(concursosData?.activeRun) ||
    runs.some((run) => run.status === 'RUNNING') ||
    triggerMutation.isPending;

  const displayedItems = useMemo(() => {
    const items = concursosData?.items ?? [];
    if (activeTab === 'DISMISSED') {
      return items.filter((item) => item.isDismissed);
    }
    return items;
  }, [activeTab, concursosData?.items]);

  const counts = concursosData?.counts ?? {
    open: 0,
    upcoming: 0,
    closed: 0,
    favorites: 0,
    dismissed: 0,
    totalActive: 0,
  };

  async function handleTriggerSearch(): Promise<void> {
    try {
      await triggerMutation.mutateAsync(undefined);
      toast.success(copy.searchStartedToast);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '';
      if (message.toLowerCase().includes('already in progress')) {
        toast.info(copy.searchAlreadyRunning);
      } else {
        toast.error(copy.searchStartError);
      }
    }
  }

  async function handleUpdateConcurso(id: string, payload: UpdateConcursoPayload): Promise<void> {
    try {
      await updateMutation.mutateAsync({ id, payload });
      toast.success(copy.savedToast);
    } catch {
      toast.error(copy.updateError);
    }
  }

  async function handleDismissNotifications(ids?: string[]): Promise<void> {
    try {
      await dismissNotificationsMutation.mutateAsync(ids);
    } catch {
      toast.error(copy.notifications.dismissError);
    }
  }

  const tabs: Array<{ key: TabKey; count: number }> = [
    { key: 'ACTIVE', count: counts.open + counts.upcoming },
    { key: 'OPEN', count: counts.open },
    { key: 'UPCOMING', count: counts.upcoming },
    { key: 'CLOSED', count: counts.closed },
    { key: 'FAVORITES', count: counts.favorites },
    { key: 'DISMISSED', count: counts.dismissed },
    { key: 'ALL', count: counts.totalActive },
  ];

  const locationOptions: Array<ConcursoLocationScope | 'ALL'> = [
    'ALL',
    'SANTA_CATARINA',
    'REMOTE',
    'NACIONAL',
  ];

  return (
    <div
      lang={language === 'pt' ? 'pt-BR' : 'en'}
      className="min-h-screen w-full max-w-full overflow-x-clip bg-background"
    >
      <AppHeader activePage="concursos" />

      <main className="container mx-auto space-y-6 px-4 py-6 sm:py-8">
        {/* Title + Run Search Now action */}
        <section className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div className="flex items-start gap-3">
            <span className="rounded-lg bg-primary/10 p-2.5 text-primary">
              <GraduationCap className="h-6 w-6" />
            </span>
            <div>
              <h2 className="text-lg font-semibold sm:text-xl">{copy.pageTitle}</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">{copy.pageSubtitle}</p>
            </div>
          </div>

          <Button
            type="button"
            onClick={() => void handleTriggerSearch()}
            disabled={isSearchRunning}
            className="gap-2 self-start sm:self-center"
          >
            {isSearchRunning ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            {isSearchRunning ? copy.searchRunning : copy.runSearchNow}
          </Button>
        </section>

        {/* Unread exam notifications banner */}
        <ConcursoNotificationsBanner
          notifications={unreadNotifications}
          language={language}
          isDismissing={dismissNotificationsMutation.isPending}
          onDismissOne={(id) => void handleDismissNotifications([id])}
          onDismissAll={() => void handleDismissNotifications()}
        />

        {/* Last search run & per-site log */}
        <ConcursoSearchLogPanel runs={runs} language={language} />

        {/* Tabs & filters */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label={copy.concursos}>
            {tabs.map((tab) => {
              const selected = activeTab === tab.key;
              return (
                <Button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  variant={selected ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => {
                    setActiveTab(tab.key);
                  }}
                  className="gap-1.5"
                >
                  <span>{copy.tabs[tab.key]}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                      selected ? 'bg-white/20 text-white' : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {tab.count}
                  </span>
                </Button>
              );
            })}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {locationOptions.map((loc) => (
                <Button
                  key={loc}
                  type="button"
                  size="sm"
                  variant={locationFilter === loc ? 'secondary' : 'ghost'}
                  onClick={() => {
                    setLocationFilter(loc);
                  }}
                  className="text-xs"
                >
                  {copy.locations[loc]}
                </Button>
              ))}
            </div>

            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={searchText}
                onChange={(event) => {
                  setSearchText(event.target.value);
                }}
                placeholder={copy.searchPlaceholder}
                aria-label={copy.searchPlaceholder}
                className="pl-8"
              />
            </div>
          </div>
        </section>

        {/* Results */}
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border bg-card p-10 text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>{copy.loading}</span>
          </div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/40 bg-card p-8 text-center">
            <AlertCircle className="h-6 w-6 text-destructive" />
            <p className="text-sm text-muted-foreground">{copy.loadError}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
              {copy.retry}
            </Button>
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-card p-10 text-center">
            <p className="font-medium text-foreground">{copy.emptyTitle}</p>
            <p className="mt-1 text-sm text-muted-foreground">{copy.emptyHint}</p>
          </div>
        ) : (
          <section className="grid gap-4">
            {displayedItems.map((concurso) => (
              <ConcursoCard
                key={concurso.id}
                concurso={concurso}
                language={language}
                isUpdating={updateMutation.isPending}
                onUpdate={handleUpdateConcurso}
              />
            ))}
          </section>
        )}
      </main>
    </div>
  );
}
