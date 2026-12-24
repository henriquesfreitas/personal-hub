import React, { useMemo, useState } from 'react';
import { Archive, BellRing, Loader2, RefreshCw, ShoppingBag, Tag, Ticket } from 'lucide-react';
import { toast } from 'sonner';
import { AppHeader } from '@/components/AppHeader';
import { EditPromotionDialog, MarkBoughtDialog } from '@/components/EditPromotionDialog';
import { PromotionHistoryDialog } from '@/components/PromotionHistoryDialog';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/language-context';
import {
  useArchivePromotion,
  useCheckAllPromotions,
  useCheckPromotion,
  useCheckPromotionCoupons,
  useCreatePromotion,
  useDeletePromotion,
  useMarkPromotionBought,
  usePromotions,
  useRestorePromotion,
  useUpdatePromotion,
} from '@/hooks/usePromotions';
import { promotionsCopy } from '@/i18n/promotions';
import type { CreatePromotionData, PromotionWatch, UpdatePromotionData } from '@/types/promotion';
import { ActivePromotionCard } from '@/features/promotions/ActivePromotionCard';
import { AddPromotionForm } from '@/features/promotions/AddPromotionForm';
import { PromotionHistorySection } from '@/features/promotions/PromotionHistorySection';

export function PromotionsPage(): React.JSX.Element {
  const { language } = useLanguage();
  const [historyWatch, setHistoryWatch] = useState<PromotionWatch | null>(null);
  const [editingWatch, setEditingWatch] = useState<PromotionWatch | null>(null);
  const [buyingWatch, setBuyingWatch] = useState<PromotionWatch | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [copiedCodeKey, setCopiedCodeKey] = useState<string | null>(null);
  const [showBought, setShowBought] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const copy = promotionsCopy[language];

  const { data: watches = [], isLoading, isError, refetch } = usePromotions();
  const createMutation = useCreatePromotion();
  const updateMutation = useUpdatePromotion();
  const checkMutation = useCheckPromotion();
  const checkAllMutation = useCheckAllPromotions();
  const checkCouponsMutation = useCheckPromotionCoupons();
  const markBoughtMutation = useMarkPromotionBought();
  const archiveMutation = useArchivePromotion();
  const restoreMutation = useRestorePromotion();
  const deleteMutation = useDeletePromotion();

  const activeWatches = useMemo(
    () =>
      watches
        .filter((w) => w.status === 'ACTIVE')
        .sort((a, b) => Number(b.isTargetReached) - Number(a.isTargetReached)),
    [watches],
  );
  const boughtWatches = useMemo(() => watches.filter((w) => w.status === 'BOUGHT'), [watches]);
  const archivedWatches = useMemo(() => watches.filter((w) => w.status === 'ARCHIVED'), [watches]);
  const reachedCount = useMemo(
    () => activeWatches.filter((w) => w.isTargetReached).length,
    [activeWatches],
  );
  const blockedCount = useMemo(
    () => activeWatches.filter((w) => w.lastFetchStatus === 'BLOCKED').length,
    [activeWatches],
  );

  async function handleCreateWatch(data: CreatePromotionData): Promise<boolean> {
    try {
      await createMutation.mutateAsync(data);
      toast.success(copy.createdToast);
      return true;
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
      return false;
    }
  }

  async function handleCheckOne(id: string): Promise<void> {
    setCheckingId(id);
    try {
      await checkMutation.mutateAsync(id);
      toast.success(copy.checkedToast);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
    } finally {
      setCheckingId(null);
    }
  }

  async function handleCheckAll(): Promise<void> {
    try {
      const result = await checkAllMutation.mutateAsync();
      toast.success(copy.checkedAllToast(result.checkedCount));
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
    }
  }

  async function handleCheckCoupons(): Promise<void> {
    try {
      const result = await checkCouponsMutation.mutateAsync();
      toast.success(copy.checkedCouponsToast(result.matchedCount, result.couponsFound));
      const failedSources = result.sourceLogs.filter((log) => log.status !== 'OK');
      if (failedSources.length > 0) {
        toast.warning(
          failedSources
            .map((log) => `${copy.couponSources[log.source]}: ${log.errorMessage ?? log.status}`)
            .join(' · '),
        );
      }
      if (result.limitations.length > 0) {
        toast.warning(result.limitations.join(' · '));
      }
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
    }
  }

  async function handleCopyCouponCode(matchId: string, code: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCodeKey(matchId);
      toast.success(copy.couponCodeCopied(code));
      setTimeout(() => {
        setCopiedCodeKey((prev) => (prev === matchId ? null : prev));
      }, 2_000);
    } catch {
      toast.error(copy.actionError);
    }
  }

  async function handleUpdateWatch(id: string, data: UpdatePromotionData): Promise<void> {
    try {
      await updateMutation.mutateAsync({ id, data });
      setEditingWatch(null);
      toast.success(copy.updatedToast);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
    }
  }

  async function handleMarkBought(id: string, boughtPrice: number | null): Promise<void> {
    try {
      await markBoughtMutation.mutateAsync({ id, boughtPrice });
      setBuyingWatch(null);
      toast.success(copy.boughtToast);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
    }
  }

  async function handleArchive(id: string): Promise<void> {
    try {
      await archiveMutation.mutateAsync(id);
      toast.success(copy.archivedToast);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
    }
  }

  async function handleRestore(id: string): Promise<void> {
    try {
      await restoreMutation.mutateAsync(id);
      toast.success(copy.restoredToast);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
    }
  }

  async function handleDelete(id: string): Promise<void> {
    try {
      await deleteMutation.mutateAsync(id);
      toast.success(copy.deletedToast);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : copy.actionError);
    }
  }

  return (
    <div
      lang={language === 'pt' ? 'pt-BR' : 'en'}
      className="min-h-screen w-full overflow-x-clip bg-background"
    >
      <AppHeader activePage="promotions" />

      <main className="container mx-auto grid gap-6 px-4 py-6 sm:py-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="rounded-lg bg-primary/10 p-2 text-primary">
                <Tag className="h-5 w-5" />
              </span>
              <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{copy.pageTitle}</h2>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-medium text-muted-foreground">
              {copy.activeSummary(activeWatches.length, reachedCount, blockedCount)}
            </span>
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleCheckCoupons()}
              disabled={checkCouponsMutation.isPending || activeWatches.length === 0}
            >
              {checkCouponsMutation.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {copy.checkingCoupons}
                </>
              ) : (
                <>
                  <Ticket className="mr-2 h-4 w-4" />
                  {copy.checkCouponsNow}
                </>
              )}
            </Button>
            <Button
              type="button"
              onClick={() => void handleCheckAll()}
              disabled={checkAllMutation.isPending || activeWatches.length === 0}
            >
              {checkAllMutation.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {copy.checkingAll}
                </>
              ) : (
                <>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  {copy.checkAllNow}
                </>
              )}
            </Button>
          </div>
        </div>

        {reachedCount > 0 && (
          <div
            role="status"
            className="flex items-center gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-emerald-800 dark:text-emerald-200"
          >
            <BellRing className="h-5 w-5 shrink-0" />
            <span className="text-sm font-semibold">{copy.reachedBannerTitle(reachedCount)}</span>
          </div>
        )}

        <AddPromotionForm
          language={language}
          isPending={createMutation.isPending}
          onSubmit={handleCreateWatch}
        />

        <section className="rounded-xl border bg-card p-4 shadow-sm sm:p-6">
          <h3 className="mb-4 text-base font-semibold">
            {copy.activeItems} ({activeWatches.length})
          </h3>

          {isLoading ? (
            <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {copy.loading}
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <p className="text-sm text-destructive">{copy.loadError}</p>
              <Button variant="outline" size="sm" onClick={() => void refetch()}>
                {copy.retry}
              </Button>
            </div>
          ) : activeWatches.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{copy.noActiveItems}</p>
          ) : (
            <div className="grid gap-4">
              {activeWatches.map((watch) => (
                <ActivePromotionCard
                  key={watch.id}
                  watch={watch}
                  language={language}
                  isCheckingThis={checkingId === watch.id && checkMutation.isPending}
                  isCheckAllPending={checkAllMutation.isPending}
                  copiedCodeKey={copiedCodeKey}
                  onCheckOne={(id) => void handleCheckOne(id)}
                  onHistory={setHistoryWatch}
                  onEdit={setEditingWatch}
                  onMarkBought={setBuyingWatch}
                  onArchive={(id) => void handleArchive(id)}
                  onDelete={(id) => void handleDelete(id)}
                  onCopyCouponCode={(matchId, code) => void handleCopyCouponCode(matchId, code)}
                />
              ))}
            </div>
          )}
        </section>

        <PromotionHistorySection
          title={copy.boughtSection}
          icon={ShoppingBag}
          watches={boughtWatches}
          expanded={showBought}
          variant="bought"
          language={language}
          onToggle={() => { setShowBought((prev) => !prev); }}
          onHistory={setHistoryWatch}
          onRestore={(id) => void handleRestore(id)}
          onDelete={(id) => void handleDelete(id)}
        />

        <PromotionHistorySection
          title={copy.archivedSection}
          icon={Archive}
          watches={archivedWatches}
          expanded={showArchived}
          variant="archived"
          language={language}
          onToggle={() => { setShowArchived((prev) => !prev); }}
          onHistory={setHistoryWatch}
          onRestore={(id) => void handleRestore(id)}
          onDelete={(id) => void handleDelete(id)}
        />
      </main>

      <PromotionHistoryDialog
        watch={historyWatch}
        open={Boolean(historyWatch)}
        language={language}
        onOpenChange={(open) => {
          if (!open) setHistoryWatch(null);
        }}
      />

      <EditPromotionDialog
        key={editingWatch?.id ?? 'edit-none'}
        watch={editingWatch}
        open={Boolean(editingWatch)}
        language={language}
        isSaving={updateMutation.isPending}
        onOpenChange={(open) => {
          if (!open) setEditingWatch(null);
        }}
        onSave={handleUpdateWatch}
      />

      <MarkBoughtDialog
        key={buyingWatch?.id ?? 'buy-none'}
        watch={buyingWatch}
        open={Boolean(buyingWatch)}
        language={language}
        isSaving={markBoughtMutation.isPending}
        onOpenChange={(open) => {
          if (!open) setBuyingWatch(null);
        }}
        onConfirm={handleMarkBought}
      />
    </div>
  );
}
