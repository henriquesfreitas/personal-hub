import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, RefreshCw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { AppHeader, type InvestmentHeaderAction } from '@/components/AppHeader';
import { AddInvestmentForm } from '@/components/AddInvestmentForm';
import { InvestmentTable } from '@/components/InvestmentTable';
import { OrderModal } from '@/components/OrderModal';
import { ArchiveConfirmDialog } from '@/components/ArchiveConfirmDialog';
import { ArchiveSection } from '@/components/ArchiveSection';
import { AllOrdersSection } from '@/components/AllOrdersSection';
import { CommentModal } from '@/components/CommentModal';
import { PortfolioAllocationDialog } from '@/components/PortfolioAllocationDialog';
import { CorporateEventsBanner } from '@/components/CorporateEventsBanner';
import { CorporateEventReviewDialog } from '@/components/CorporateEventReviewDialog';
import { CorporateEventRunLogsDialog } from '@/components/CorporateEventRunLogsDialog';
import { useActiveInvestments, useArchivedInvestments } from '@/hooks/useInvestments';
import {
  useCorporateEvents,
  useTriggerCorporateEventCheck,
} from '@/hooks/useCorporateEvents';
import { getInitialAppLanguage, saveAppLanguage, type AppLanguage } from '@/i18n/language';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { InvestmentListItem } from '@/types/investment';
import { getInvestmentDisplayName } from '@/lib/investment-helpers';

/**
 * Home page — single page of the app (v2).
 * Orchestrates all v2 components: investment registration, active portfolio table,
 * order modal, archive confirmation dialog, and archived investments section.
 *
 * State ownership:
 * - Order modal: which investment is selected + open/close
 * - Archive dialog: which investment is being archived + open/close
 *
 * @example <HomePage />
 */
export function HomePage(): React.JSX.Element {
  const { data: investments = [], isLoading, isError, refetch, pricesLoading } = useActiveInvestments();
  const { data: archivedInvestments = [] } = useArchivedInvestments();
  const [language, setLanguage] = useState<AppLanguage>(() => getInitialAppLanguage());
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [allocationDialogOpen, setAllocationDialogOpen] = useState(false);

  // ── Corporate Events state ───────────────────────────────────────────────────
  const { data: pendingEventsData } = useCorporateEvents({ status: 'PENDING' });
  const triggerEventCheck = useTriggerCorporateEventCheck();
  const [eventsDialogOpen, setEventsDialogOpen] = useState(false);
  const [eventsFilterInvestmentId, setEventsFilterInvestmentId] = useState<string | null>(null);
  const [runLogsDialogOpen, setRunLogsDialogOpen] = useState(false);

  const pendingEvents = useMemo(
    () => pendingEventsData?.items ?? [],
    [pendingEventsData?.items],
  );
  const isCheckingEvents =
    triggerEventCheck.isPending || Boolean(pendingEventsData?.activeRun);
  const eventsCopy = corporateEventsCopy[language];

  const pendingEventCountByInvestmentId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of pendingEvents) {
      counts.set(item.investmentId, (counts.get(item.investmentId) ?? 0) + 1);
    }
    return counts;
  }, [pendingEvents]);

  function handleLanguageChange(nextLanguage: AppLanguage): void {
    setLanguage(nextLanguage);
    saveAppLanguage(nextLanguage);
  }

  function handleCheckCorporateEventsNow(): void {
    triggerEventCheck.mutate(undefined, {
      onSuccess: () => {
        toast.success(eventsCopy.checkStartedToast);
      },
      onError: (err) => {
        toast.error(err.message);
      },
    });
  }

  function handleOpenCorporateEventsForTicker(investmentId: string): void {
    setEventsFilterInvestmentId(investmentId);
    setEventsDialogOpen(true);
  }
  const hasPlannedBuys = investments.some((investment) => investment.targetBuyQuantity !== null
    && Number.isFinite(Number(investment.targetBuyQuantity))
    && Number(investment.targetBuyQuantity) > 0);
  const hasPlannedSells = investments.some((investment) => investment.targetSellQuantity !== null
    && Number.isFinite(Number(investment.targetSellQuantity))
    && Number(investment.targetSellQuantity) > 0);
  const hasWatchlist = investments.some((investment) => Number(investment.position.quantity) === 0);

  // ── Order modal state ────────────────────────────────────────────────────────
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [selectedInvestment, setSelectedInvestment] = useState<InvestmentListItem | null>(null);

  // ── Comment modal state ──────────────────────────────────────────────────────
  const [commentModalOpen, setCommentModalOpen] = useState(false);
  const [commentInvestmentId, setCommentInvestmentId] = useState<string | null>(null);
  const [commentTicker, setCommentTicker] = useState<string | null>(null);
  const [commentSector, setCommentSector] = useState<string | null>(null);
  const [commentRecommendation, setCommentRecommendation] = useState<number | null>(null);
  const modalInvestment = investments.find((investment) => investment.id === commentInvestmentId)
    ?? archivedInvestments.find((investment) => investment.id === commentInvestmentId)
    ?? null;

  // ── Archive dialog state ─────────────────────────────────────────────────────
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [archivingInvestment, setArchivingInvestment] = useState<InvestmentListItem | null>(null);

  // ── Handlers ──────────────────────────────────────────────────────────────────

  function handleAddOrder(investment: InvestmentListItem): void {
    setSelectedInvestment(investment);
    setOrderModalOpen(true);
  }

  function handleTickerClick(id: string, ticker: string, sector: string | null, recommendation: number | null): void {
    setCommentInvestmentId(id);
    setCommentTicker(ticker);
    setCommentSector(sector);
    setCommentRecommendation(recommendation);
    setCommentModalOpen(true);
  }

  function handleOpenTickerOrders(investmentId: string): void {
    const investment = investments.find((item) => item.id === investmentId);
    if (!investment) return;

    setSelectedInvestment(investment);
    setOrderModalOpen(true);
    handleCommentModalOpenChange(false);
  }

  function handleOpenTickerModal(investment: InvestmentListItem): void {
    setCommentInvestmentId(investment.id);
    setCommentTicker(getInvestmentDisplayName(investment));
    setCommentSector(investment.sector);
    setCommentRecommendation(investment.recommendation);
    setCommentModalOpen(true);
    handleOrderModalOpenChange(false);
  }

  function handleCommentModalOpenChange(open: boolean): void {
    setCommentModalOpen(open);
    if (!open) {
      setCommentInvestmentId(null);
      setCommentTicker(null);
      setCommentSector(null);
      setCommentRecommendation(null);
    }
  }

  function handleArchiveClick(investment: InvestmentListItem): void {
    setArchivingInvestment(investment);
    setArchiveDialogOpen(true);
  }

  function handleOrderModalOpenChange(open: boolean): void {
    setOrderModalOpen(open);
    // Clear selected investment when modal closes so OrderModal returns null
    // and avoids a brief flash of stale content during the close animation
    if (!open) {
      setSelectedInvestment(null);
    }
  }

  function handleArchiveDialogOpenChange(open: boolean): void {
    setArchiveDialogOpen(open);
    if (!open) {
      setArchivingInvestment(null);
    }
  }

  function navigateToSection(sectionId: string): void {
    if (sectionId === 'watchlist') setWatchlistOpen(true);
    requestAnimationFrame(() => {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  const investmentActions: InvestmentHeaderAction[] = [
    {
      id: 'corporate-events',
      label: eventsCopy.headerAction,
      icon: 'corporate-events',
      badgeCount: pendingEvents.length,
      onSelect: () => {
        setEventsFilterInvestmentId(null);
        setEventsDialogOpen(true);
      },
    },
    {
      id: 'portfolio-allocation',
      label: 'Portfolio Allocation',
      icon: 'allocation',
      onSelect: () => setAllocationDialogOpen(true),
    },
    ...(hasPlannedBuys
      ? [{
          id: 'planned-buys',
          label: 'Planned Buys',
          icon: 'planned-buys' as const,
          onSelect: () => navigateToSection('planned-buys'),
        }]
      : []),
    ...(hasPlannedSells
      ? [{
          id: 'planned-sells',
          label: 'Planned Sells',
          icon: 'planned-sells' as const,
          onSelect: () => navigateToSection('planned-sells'),
        }]
      : []),
    ...(hasWatchlist
      ? [{
          id: 'watchlist',
          label: 'Watchlist',
          icon: 'watchlist' as const,
          onSelect: () => navigateToSection('watchlist'),
        }]
      : []),
  ];

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-background">
      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <AppHeader
        id="top"
        activePage="investments"
        containerVariant="wide"
        language={language}
        onLanguageChange={handleLanguageChange}
        investmentActions={investmentActions}
        searchSlot={(
          <TickerSearch
            investments={investments}
            onSelect={(investment) => handleTickerClick(
              investment.id,
              getInvestmentDisplayName(investment),
              investment.sector,
              investment.recommendation,
            )}
          />
        )}
      />
      <main className="mx-auto w-full max-w-[1720px] px-2 py-6 sm:px-3 sm:py-8 lg:px-4">
        <CorporateEventsBanner
          pendingEvents={pendingEvents}
          isChecking={isCheckingEvents}
          language={language}
          onReviewAll={() => {
            setEventsFilterInvestmentId(null);
            setEventsDialogOpen(true);
          }}
          onSelectTicker={handleOpenCorporateEventsForTicker}
          onCheckNow={handleCheckCorporateEventsNow}
          onOpenRunHistory={() => setRunLogsDialogOpen(true)}
        />

        <section className="mb-6 rounded-xl border bg-card p-4 shadow-sm sm:p-5">
          <h2 className="mb-3 text-lg font-semibold">Add Investment</h2>
          <AddInvestmentForm />
        </section>

      {/* ── Error state (server/DB unreachable) ─────────────────────────────── */}
      {isError && (
        <div className="mb-4 flex items-center gap-3 rounded-md border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Unable to load investments. The server may be unavailable.</span>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-destructive hover:text-destructive"
            onClick={() => void refetch()}
          >
            <RefreshCw className="mr-1 h-3 w-3" />
            Retry
          </Button>
        </div>
      )}

      {/* ── Active investments table ─────────────────────────────────────────── */}
      <section className="rounded-xl border bg-card p-3 shadow-sm sm:p-5 md:px-0">
        <InvestmentTable
          investments={investments}
          isLoading={isLoading}
          pricesLoading={pricesLoading}
          onAddOrder={handleAddOrder}
          onArchive={handleArchiveClick}
          onTickerClick={handleTickerClick}
          watchlistOpen={watchlistOpen}
          onToggleWatchlist={() => setWatchlistOpen((open) => !open)}
          pendingEventCountByInvestmentId={pendingEventCountByInvestmentId}
          onCorporateEventBadgeClick={handleOpenCorporateEventsForTicker}
          language={language}
        />
      </section>

      {/* ── All orders history ───────────────────────────────────────────────── */}
      <section className="mt-8 rounded-xl border bg-card p-4 shadow-sm sm:p-5">
        <AllOrdersSection />
      </section>

      {/* ── Archive section ──────────────────────────────────────────────────── */}
      <section className="mt-8 rounded-xl border bg-card p-4 shadow-sm sm:p-5">
        <ArchiveSection onTickerClick={handleTickerClick} />
      </section>

      {/* ── Comment modal ─────────────────────────────────────────────────────── */}
      <CommentModal
        open={commentModalOpen}
        onOpenChange={handleCommentModalOpenChange}
        investmentId={commentInvestmentId}
        ticker={commentTicker}
        sector={commentSector}
        recommendation={commentRecommendation}
        investment={modalInvestment}
        activeInvestments={investments}
        onOpenOrders={handleOpenTickerOrders}
        pendingEventCount={
          commentInvestmentId ? (pendingEventCountByInvestmentId.get(commentInvestmentId) ?? 0) : 0
        }
        onOpenCorporateEvents={(invId) => {
          handleCommentModalOpenChange(false);
          handleOpenCorporateEventsForTicker(invId);
        }}
        language={language}
      />

      {/* ── Corporate events dialogs ─────────────────────────────────────────── */}
      <CorporateEventReviewDialog
        open={eventsDialogOpen}
        onOpenChange={setEventsDialogOpen}
        language={language}
        filterInvestmentId={eventsFilterInvestmentId}
        onClearFilter={() => setEventsFilterInvestmentId(null)}
        isChecking={isCheckingEvents}
        onCheckNow={handleCheckCorporateEventsNow}
        onOpenRunHistory={() => setRunLogsDialogOpen(true)}
      />

      <CorporateEventRunLogsDialog
        open={runLogsDialogOpen}
        onOpenChange={setRunLogsDialogOpen}
        language={language}
        isChecking={isCheckingEvents}
        onCheckNow={handleCheckCorporateEventsNow}
      />

      {/* ── Order modal ──────────────────────────────────────────────────────── */}
      <OrderModal
        open={orderModalOpen}
        onOpenChange={handleOrderModalOpenChange}
        investment={selectedInvestment}
        onOpenTicker={handleOpenTickerModal}
      />

      {/* ── Portfolio allocation dialog ──────────────────────────────────────── */}
      <PortfolioAllocationDialog
        investments={investments}
        open={allocationDialogOpen}
        onOpenChange={setAllocationDialogOpen}
        hideTrigger
      />

      {/* ── Archive confirmation dialog ──────────────────────────────────────── */}
      <ArchiveConfirmDialog
        open={archiveDialogOpen}
        onOpenChange={handleArchiveDialogOpenChange}
        investment={archivingInvestment}
        onSuccess={() => setArchivingInvestment(null)}
      />
      </main>
    </div>
  );
}

interface TickerSearchProps {
  investments: InvestmentListItem[];
  onSelect: (investment: InvestmentListItem) => void;
}

function TickerSearch({ investments, onSelect }: TickerSearchProps): React.JSX.Element {
  const [searchText, setSearchText] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const normalizedSearch = searchText.trim().toLocaleLowerCase();
  const results = normalizedSearch
    ? investments.filter((investment) => [
        investment.ticker,
        investment.displayName ?? '',
        investment.sector ?? '',
        investment.treasuryProductName ?? '',
      ].some((value) => value.toLocaleLowerCase().includes(normalizedSearch))).slice(0, 8)
    : [];

  useEffect(() => {
    if (!isOpen) return;

    function handlePointerDown(event: MouseEvent): void {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setIsOpen(false);
      }
    }

    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isOpen]);

  function selectInvestment(investment: InvestmentListItem): void {
    onSelect(investment);
    setSearchText('');
    setIsOpen(false);
  }

  return (
    <div ref={containerRef} className="relative w-full">
      <label htmlFor="ticker-search" className="sr-only">Search tickers</label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          id="ticker-search"
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isOpen && normalizedSearch.length > 0}
          aria-controls="ticker-search-results"
          aria-label="Search tickers"
          autoComplete="off"
          placeholder="Search ticker or name"
          value={searchText}
          onFocus={() => setIsOpen(true)}
          onChange={(event) => {
            setSearchText(event.target.value);
            setIsOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setIsOpen(false);
            if (event.key === 'Enter' && results[0]) selectInvestment(results[0]);
          }}
          className="h-9 w-full rounded-lg border border-white/25 bg-white/95 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground shadow-xs transition-colors focus:bg-background focus:outline-none focus:ring-2 focus:ring-white/75 dark:bg-card/90"
        />
      </div>
      {isOpen && normalizedSearch.length > 0 && (
        <div
          id="ticker-search-results"
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-72 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {results.length > 0 ? results.map((investment) => (
            <button
              key={investment.id}
              type="button"
              role="option"
              aria-selected="false"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectInvestment(investment)}
              className="flex w-full flex-col rounded-sm px-3 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            >
              <span className="text-sm font-semibold">{getInvestmentDisplayName(investment)}</span>
              {(investment.sector || investment.treasuryProductName) && (
                <span className="text-xs text-muted-foreground">
                  {investment.sector ?? investment.treasuryProductName}
                </span>
              )}
            </button>
          )) : (
            <p className="px-3 py-2 text-sm text-muted-foreground">No matching tickers</p>
          )}
        </div>
      )}
    </div>
  );
}
