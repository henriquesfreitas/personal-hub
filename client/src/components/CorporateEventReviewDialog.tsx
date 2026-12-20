import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  useApproveCorporateEvent,
  useCorporateEvents,
  useDismissCorporateEvent,
  useReopenCorporateEvent,
} from '@/hooks/useCorporateEvents';
import type { AppLanguage } from '@/i18n/language';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type {
  ApproveCorporateEventPayload,
  CorporateEventItem,
  CorporateEventStatus,
} from '@/types/corporate-event';
import { formatQuantity } from '@/lib/utils';

export interface ApprovalPreviewInput {
  ticker: string;
  quantity: number;
  averagePrice: number;
  targetBuyPrice: number | null;
  targetSellPrice: number | null;
  targetBuyQuantity: number | null;
  targetSellQuantity: number | null;
  applyOrder: boolean;
  orderType: 'SPLIT' | 'BONUS' | null;
  orderQuantity: number | null;
  orderPrice: number | null;
  adjustTargets: boolean;
  targetFactor: number | null;
  renameTicker: boolean;
  newTicker: string;
}

export interface ApprovalPreviewResult {
  beforeTicker: string;
  afterTicker: string;
  beforeQuantity: number;
  afterQuantity: number;
  beforeAveragePrice: number;
  afterAveragePrice: number;
  beforeTargetBuyPrice: number | null;
  afterTargetBuyPrice: number | null;
  beforeTargetSellPrice: number | null;
  afterTargetSellPrice: number | null;
  beforeTargetBuyQuantity: number | null;
  afterTargetBuyQuantity: number | null;
  beforeTargetSellQuantity: number | null;
  afterTargetSellQuantity: number | null;
  hasAnyMutation: boolean;
}

function round8(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

/** Pure helper computing live Before → After portfolio metrics as the user edits approval controls. */
export function computeApprovalPreview(input: ApprovalPreviewInput): ApprovalPreviewResult {
  const beforeTicker = input.ticker;
  const trimmedNewTicker = input.newTicker.trim().toUpperCase();
  const afterTicker =
    input.renameTicker && trimmedNewTicker.length > 0 ? trimmedNewTicker : beforeTicker;

  const beforeQuantity = input.quantity;
  const beforeAveragePrice = input.averagePrice;
  let afterQuantity = beforeQuantity;
  let afterAveragePrice = beforeAveragePrice;

  if (input.applyOrder && input.orderQuantity !== null && input.orderQuantity > 0) {
    if (input.orderType === 'SPLIT') {
      afterQuantity = round8(beforeQuantity * input.orderQuantity);
      afterAveragePrice =
        beforeQuantity > 0 ? round8(beforeAveragePrice / input.orderQuantity) : 0;
    } else if (input.orderType === 'BONUS') {
      const unitCost =
        input.orderPrice !== null && Number.isFinite(input.orderPrice) && input.orderPrice > 0
          ? input.orderPrice
          : 0;
      afterQuantity = round8(beforeQuantity + input.orderQuantity);
      afterAveragePrice =
        afterQuantity > 0
          ? round8(
              (beforeQuantity * beforeAveragePrice + input.orderQuantity * unitCost) /
                afterQuantity,
            )
          : 0;
    }
  }

  const scaleFactor =
    input.adjustTargets && input.targetFactor !== null && input.targetFactor > 0
      ? input.targetFactor
      : null;

  const afterTargetBuyPrice =
    input.targetBuyPrice !== null && scaleFactor !== null
      ? round8(input.targetBuyPrice / scaleFactor)
      : input.targetBuyPrice;
  const afterTargetSellPrice =
    input.targetSellPrice !== null && scaleFactor !== null
      ? round8(input.targetSellPrice / scaleFactor)
      : input.targetSellPrice;
  const afterTargetBuyQuantity =
    input.targetBuyQuantity !== null && scaleFactor !== null
      ? round8(input.targetBuyQuantity * scaleFactor)
      : input.targetBuyQuantity;
  const afterTargetSellQuantity =
    input.targetSellQuantity !== null && scaleFactor !== null
      ? round8(input.targetSellQuantity * scaleFactor)
      : input.targetSellQuantity;

  const hasAnyMutation =
    afterTicker !== beforeTicker ||
    afterQuantity !== beforeQuantity ||
    afterAveragePrice !== beforeAveragePrice ||
    afterTargetBuyPrice !== input.targetBuyPrice ||
    afterTargetSellPrice !== input.targetSellPrice ||
    afterTargetBuyQuantity !== input.targetBuyQuantity ||
    afterTargetSellQuantity !== input.targetSellQuantity;

  return {
    beforeTicker,
    afterTicker,
    beforeQuantity,
    afterQuantity,
    beforeAveragePrice,
    afterAveragePrice,
    beforeTargetBuyPrice: input.targetBuyPrice,
    afterTargetBuyPrice,
    beforeTargetSellPrice: input.targetSellPrice,
    afterTargetSellPrice,
    beforeTargetBuyQuantity: input.targetBuyQuantity,
    afterTargetBuyQuantity,
    beforeTargetSellQuantity: input.targetSellQuantity,
    afterTargetSellQuantity,
    hasAnyMutation,
  };
}

function getSafeExternalUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function formatCurrency(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function parsePositiveInput(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export interface CorporateEventReviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: AppLanguage;
  filterInvestmentId: string | null;
  onClearFilter: () => void;
  isChecking: boolean;
  onCheckNow: () => void;
  onOpenRunHistory: () => void;
}

export function CorporateEventReviewDialog({
  open,
  onOpenChange,
  language,
  filterInvestmentId,
  onClearFilter,
  isChecking,
  onCheckNow,
  onOpenRunHistory,
}: CorporateEventReviewDialogProps): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<CorporateEventStatus>('PENDING');
  const copy = corporateEventsCopy[language];

  const { data, isLoading, isError, error } = useCorporateEvents(
    {
      status: activeTab,
      ...(filterInvestmentId ? { investmentId: filterInvestmentId } : {}),
    },
    open,
  );

  const items = data?.items ?? [];
  const counts = data?.counts ?? { pending: 0, approved: 0, dismissed: 0 };
  const filteredTicker = filterInvestmentId
    ? items[0]?.investment.ticker ?? null
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[920px]">
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-2 pr-8">
            <div>
              <DialogTitle>{copy.dialogTitle}</DialogTitle>
              <DialogDescription className="mt-1">{copy.dialogDescription}</DialogDescription>
            </div>
            <div className="flex items-center gap-1.5">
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
        </DialogHeader>

        {/* Tabs & optional ticker filter */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          <div role="tablist" className="inline-flex rounded-lg bg-muted p-1">
            {(['PENDING', 'APPROVED', 'DISMISSED'] as const).map((status) => {
              const count =
                status === 'PENDING'
                  ? counts.pending
                  : status === 'APPROVED'
                    ? counts.approved
                    : counts.dismissed;
              const label =
                status === 'PENDING'
                  ? copy.tabs.pending
                  : status === 'APPROVED'
                    ? copy.tabs.approved
                    : copy.tabs.dismissed;
              const isSelected = activeTab === status;
              return (
                <button
                  key={status}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => {
                    setActiveTab(status);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    isSelected
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <span>{label}</span>
                  <span className="rounded-full bg-muted-foreground/15 px-1.5 py-0.5 text-[11px]">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {filterInvestmentId && (
            <div className="flex items-center gap-2 text-xs">
              <span className="rounded-full bg-primary/10 px-2.5 py-1 font-medium text-primary">
                {filteredTicker ? copy.filteredByTicker(filteredTicker) : copy.filteredByTicker('Ticker')}
              </span>
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onClearFilter}>
                {copy.showAllTickers}
              </Button>
            </div>
          )}
        </div>

        {/* Event list */}
        <div className="grid gap-4 py-1">
          {isLoading ? (
            <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading…
            </div>
          ) : isError ? (
            <p className="py-6 text-center text-sm text-destructive" role="alert">
              {error.message}
            </p>
          ) : items.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {activeTab === 'PENDING'
                ? copy.emptyTab.pending
                : activeTab === 'APPROVED'
                  ? copy.emptyTab.approved
                  : copy.emptyTab.dismissed}
            </p>
          ) : (
            items.map((event) => (
              <CorporateEventCard key={event.id} event={event} language={language} />
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CorporateEventCard({
  event,
  language,
}: {
  event: CorporateEventItem;
  language: AppLanguage;
}): React.JSX.Element {
  const copy = corporateEventsCopy[language];
  const approveMutation = useApproveCorporateEvent();
  const dismissMutation = useDismissCorporateEvent();
  const reopenMutation = useReopenCorporateEvent();

  const suggestion = event.suggestedAction;
  const safeSourceUrl = getSafeExternalUrl(event.sourceUrl);
  const isArchived = event.investment.archivedAt !== null;

  const defaultOrderType: 'SPLIT' | 'BONUS' =
    suggestion?.orderType ?? (event.type === 'BONUS' ? 'BONUS' : 'SPLIT');
  const defaultOrderQty =
    defaultOrderType === 'BONUS'
      ? suggestion?.bonusQuantity !== null && suggestion?.bonusQuantity !== undefined
        ? String(suggestion.bonusQuantity)
        : ''
      : suggestion?.splitFactor !== null && suggestion?.splitFactor !== undefined
        ? String(suggestion.splitFactor)
        : '';
  const defaultOrderPrice =
    defaultOrderType === 'BONUS' &&
    suggestion?.bonusUnitCost !== null &&
    suggestion?.bonusUnitCost !== undefined
      ? String(suggestion.bonusUnitCost)
      : '';

  const [applyOrder, setApplyOrder] = useState<boolean>(Boolean(suggestion?.applyOrder));
  const [orderType, setOrderType] = useState<'SPLIT' | 'BONUS'>(defaultOrderType);
  const [orderQuantityRaw, setOrderQuantityRaw] = useState<string>(defaultOrderQty);
  const [orderPriceRaw, setOrderPriceRaw] = useState<string>(defaultOrderPrice);
  const [orderDate, setOrderDate] = useState<string>(
    suggestion?.orderDate ?? event.eventDate ?? new Date().toISOString().slice(0, 10),
  );
  const [adjustTargets, setAdjustTargets] = useState<boolean>(Boolean(suggestion?.adjustTargets));
  const [targetFactorRaw, setTargetFactorRaw] = useState<string>(
    suggestion?.targetFactor !== null && suggestion?.targetFactor !== undefined
      ? String(suggestion.targetFactor)
      : '',
  );
  const [renameTicker, setRenameTicker] = useState<boolean>(Boolean(suggestion?.renameTicker));
  const [newTicker, setNewTicker] = useState<string>(suggestion?.newTicker ?? '');
  const [addComment, setAddComment] = useState<boolean>(true);
  const [commentContent, setCommentContent] = useState<string>(
    suggestion?.suggestedComment || `[${event.eventDate ?? ''}] ${event.title}\n${event.summary}`,
  );

  const parsedOrderQty = parsePositiveInput(orderQuantityRaw);
  const parsedOrderPrice = orderType === 'SPLIT' ? 0 : parsePositiveInput(orderPriceRaw);
  const parsedTargetFactor = parsePositiveInput(targetFactorRaw);

  const missingBonusCost = applyOrder && orderType === 'BONUS' && parsedOrderPrice === null;
  const invalidOrder =
    applyOrder && (parsedOrderQty === null || !/^\d{4}-\d{2}-\d{2}$/.test(orderDate) || missingBonusCost);
  const invalidTargets = adjustTargets && parsedTargetFactor === null;
  const invalidRename = renameTicker && newTicker.trim().length === 0;
  const invalidComment = addComment && commentContent.trim().length === 0;

  const canApprove =
    !isArchived &&
    !invalidOrder &&
    !invalidTargets &&
    !invalidRename &&
    !invalidComment &&
    !approveMutation.isPending;

  const preview = useMemo(
    () =>
      computeApprovalPreview({
        ticker: event.investment.ticker,
        quantity: Number(event.investment.position.quantity),
        averagePrice: Number(event.investment.position.averagePrice),
        targetBuyPrice:
          event.investment.targetBuyPrice !== null ? Number(event.investment.targetBuyPrice) : null,
        targetSellPrice:
          event.investment.targetSellPrice !== null ? Number(event.investment.targetSellPrice) : null,
        targetBuyQuantity:
          event.investment.targetBuyQuantity !== null
            ? Number(event.investment.targetBuyQuantity)
            : null,
        targetSellQuantity:
          event.investment.targetSellQuantity !== null
            ? Number(event.investment.targetSellQuantity)
            : null,
        applyOrder,
        orderType: applyOrder ? orderType : null,
        orderQuantity: parsedOrderQty,
        orderPrice: parsedOrderPrice,
        adjustTargets,
        targetFactor: parsedTargetFactor,
        renameTicker,
        newTicker,
      }),
    [
      event.investment,
      applyOrder,
      orderType,
      parsedOrderQty,
      parsedOrderPrice,
      adjustTargets,
      parsedTargetFactor,
      renameTicker,
      newTicker,
    ],
  );

  function handleApprove(): void {
    if (!canApprove) return;
    const payload: ApproveCorporateEventPayload = {
      applyOrder,
      ...(applyOrder
        ? {
            orderType,
            orderQuantity: parsedOrderQty,
            orderPrice: orderType === 'SPLIT' ? 0 : parsedOrderPrice,
            orderDate,
          }
        : {}),
      adjustTargets,
      ...(adjustTargets ? { targetFactor: parsedTargetFactor } : {}),
      renameTicker,
      ...(renameTicker ? { newTicker: newTicker.trim().toUpperCase() } : {}),
      addComment,
      ...(addComment ? { commentContent: commentContent.trim() } : {}),
    };

    approveMutation.mutate(
      { id: event.id, payload },
      {
        onSuccess: (updated) => {
          toast.success(copy.toasts.approved(updated.investment.ticker));
        },
        onError: (err) => {
          toast.error(err.message);
        },
      },
    );
  }

  function handleDismiss(): void {
    dismissMutation.mutate(event.id, {
      onSuccess: () => toast.success(copy.toasts.dismissed),
      onError: (err) => toast.error(err.message),
    });
  }

  function handleReopen(): void {
    reopenMutation.mutate(event.id, {
      onSuccess: () => toast.success(copy.toasts.reopened),
      onError: (err) => toast.error(err.message),
    });
  }

  return (
    <article className="rounded-xl border bg-card p-4 shadow-xs">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-primary/10 px-2 py-0.5 text-sm font-bold text-primary">
              {event.investment.ticker}
            </span>
            <span className="rounded-md border bg-muted px-2 py-0.5 text-xs font-medium">
              {copy.eventTypes[event.type]}
            </span>
            {event.eventDate && (
              <span className="text-xs text-muted-foreground">
                {copy.eventDateLabel}: <strong>{event.eventDate}</strong>
              </span>
            )}
            {event.aiConfidence && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                {copy.confidenceLabel}: {event.aiConfidence}
              </span>
            )}
          </div>
          <h3 className="mt-1.5 text-sm font-semibold">{event.title}</h3>
        </div>

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            {copy.sourceLabel}: {event.sourceName}
          </span>
          {safeSourceUrl && (
            <a
              href={safeSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              {copy.openSource}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>

      <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">{event.summary}</p>

      {/* Pending editing & approval workflow */}
      {event.status === 'PENDING' && (
        <div className="mt-4 grid gap-4 border-t pt-4">
          {isArchived && (
            <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{copy.archivedNotice}</span>
            </div>
          )}

          {suggestion?.alreadyAppliedOrderId && suggestion.alreadyAppliedOrderSummary && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{copy.duplicateOrderWarning(suggestion.alreadyAppliedOrderSummary)}</span>
            </div>
          )}

          {missingBonusCost && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{copy.missingBonusCostNotice}</span>
            </div>
          )}

          {/* Editable controls */}
          <div className="grid gap-3 rounded-lg bg-muted/35 p-3 text-sm">
            {/* Order toggle & inputs */}
            <div className="grid gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={applyOrder}
                  onChange={(e) => {
                    setApplyOrder(e.target.checked);
                  }}
                />
                <span>{copy.controls.applyOrder}</span>
              </label>

              {applyOrder && (
                <div className="grid grid-cols-1 gap-2 pl-6 sm:grid-cols-4">
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">{copy.controls.orderType}</span>
                    <select
                      aria-label={copy.controls.orderType}
                      value={orderType}
                      onChange={(e) => {
                        setOrderType(e.target.value as 'SPLIT' | 'BONUS');
                      }}
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                    >
                      <option value="SPLIT">SPLIT</option>
                      <option value="BONUS">BONUS</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">
                      {orderType === 'SPLIT'
                        ? copy.controls.splitFactor
                        : copy.controls.bonusQuantity}
                    </span>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      aria-label={
                        orderType === 'SPLIT'
                          ? copy.controls.splitFactor
                          : copy.controls.bonusQuantity
                      }
                      value={orderQuantityRaw}
                      onChange={(e) => {
                        setOrderQuantityRaw(e.target.value);
                      }}
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                    />
                  </label>
                  {orderType === 'BONUS' && (
                    <label className="grid gap-1 text-xs">
                      <span className="text-muted-foreground">{copy.controls.bonusUnitCost}</span>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        aria-label={copy.controls.bonusUnitCost}
                        value={orderPriceRaw}
                        onChange={(e) => {
                          setOrderPriceRaw(e.target.value);
                        }}
                        placeholder="0.00"
                        className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                      />
                    </label>
                  )}
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">{copy.controls.orderDate}</span>
                    <input
                      type="date"
                      aria-label={copy.controls.orderDate}
                      value={orderDate}
                      onChange={(e) => {
                        setOrderDate(e.target.value);
                      }}
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Target scaling toggle */}
            <div className="grid gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={adjustTargets}
                  onChange={(e) => {
                    setAdjustTargets(e.target.checked);
                  }}
                />
                <span>{copy.controls.adjustTargets}</span>
              </label>
              {adjustTargets && (
                <div className="max-w-xs pl-6">
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">{copy.controls.targetFactor}</span>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      aria-label={copy.controls.targetFactor}
                      value={targetFactorRaw}
                      onChange={(e) => {
                        setTargetFactorRaw(e.target.value);
                      }}
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Ticker rename toggle */}
            <div className="grid gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={renameTicker}
                  onChange={(e) => {
                    setRenameTicker(e.target.checked);
                  }}
                />
                <span>{copy.controls.renameTicker}</span>
              </label>
              {renameTicker && (
                <div className="max-w-xs pl-6">
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">{copy.controls.newTicker}</span>
                    <input
                      type="text"
                      aria-label={copy.controls.newTicker}
                      value={newTicker}
                      onChange={(e) => {
                        setNewTicker(e.target.value.toUpperCase());
                      }}
                      placeholder="NEW3"
                      maxLength={20}
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm uppercase"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Comment toggle */}
            <div className="grid gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={addComment}
                  onChange={(e) => {
                    setAddComment(e.target.checked);
                  }}
                />
                <span>{copy.controls.addComment}</span>
              </label>
              {addComment && (
                <div className="pl-6">
                  <textarea
                    aria-label={copy.controls.commentLabel}
                    value={commentContent}
                    onChange={(e) => {
                      setCommentContent(e.target.value);
                    }}
                    rows={3}
                    maxLength={10000}
                    className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Live Before → After Preview Box */}
          <div className="rounded-lg border bg-background p-3" aria-label={copy.preview.title}>
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {copy.preview.title}
            </h4>
            {preview.hasAnyMutation ? (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-1 pr-3 font-medium">{copy.preview.field}</th>
                      <th className="py-1 pr-3 font-medium">{copy.preview.before}</th>
                      <th className="py-1 font-medium">{copy.preview.after}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {preview.beforeTicker !== preview.afterTicker && (
                      <tr>
                        <td className="py-1.5 pr-3 text-muted-foreground">{copy.preview.ticker}</td>
                        <td className="py-1.5 pr-3 font-mono">{preview.beforeTicker}</td>
                        <td className="py-1.5 font-mono font-semibold text-primary">
                          {preview.afterTicker}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td className="py-1.5 pr-3 text-muted-foreground">{copy.preview.quantity}</td>
                      <td className="py-1.5 pr-3 tabular-nums">
                        {formatQuantity(preview.beforeQuantity)}
                      </td>
                      <td
                        className={`py-1.5 tabular-nums ${
                          preview.afterQuantity !== preview.beforeQuantity
                            ? 'font-semibold text-primary'
                            : ''
                        }`}
                      >
                        {formatQuantity(preview.afterQuantity)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5 pr-3 text-muted-foreground">
                        {copy.preview.averagePrice}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums">
                        {formatCurrency(preview.beforeAveragePrice)}
                      </td>
                      <td
                        className={`py-1.5 tabular-nums ${
                          preview.afterAveragePrice !== preview.beforeAveragePrice
                            ? 'font-semibold text-primary'
                            : ''
                        }`}
                      >
                        {formatCurrency(preview.afterAveragePrice)}
                      </td>
                    </tr>
                    {preview.beforeTargetBuyPrice !== null && (
                      <tr>
                        <td className="py-1.5 pr-3 text-muted-foreground">
                          {copy.preview.targetBuyPrice}
                        </td>
                        <td className="py-1.5 pr-3 tabular-nums">
                          {formatCurrency(preview.beforeTargetBuyPrice)}
                        </td>
                        <td
                          className={`py-1.5 tabular-nums ${
                            preview.afterTargetBuyPrice !== preview.beforeTargetBuyPrice
                              ? 'font-semibold text-primary'
                              : ''
                          }`}
                        >
                          {formatCurrency(preview.afterTargetBuyPrice)}
                        </td>
                      </tr>
                    )}
                    {preview.beforeTargetSellPrice !== null && (
                      <tr>
                        <td className="py-1.5 pr-3 text-muted-foreground">
                          {copy.preview.targetSellPrice}
                        </td>
                        <td className="py-1.5 pr-3 tabular-nums">
                          {formatCurrency(preview.beforeTargetSellPrice)}
                        </td>
                        <td
                          className={`py-1.5 tabular-nums ${
                            preview.afterTargetSellPrice !== preview.beforeTargetSellPrice
                              ? 'font-semibold text-primary'
                              : ''
                          }`}
                        >
                          {formatCurrency(preview.afterTargetSellPrice)}
                        </td>
                      </tr>
                    )}
                    {preview.beforeTargetBuyQuantity !== null && (
                      <tr>
                        <td className="py-1.5 pr-3 text-muted-foreground">
                          {copy.preview.targetBuyQuantity}
                        </td>
                        <td className="py-1.5 pr-3 tabular-nums">
                          {formatQuantity(preview.beforeTargetBuyQuantity)}
                        </td>
                        <td
                          className={`py-1.5 tabular-nums ${
                            preview.afterTargetBuyQuantity !== preview.beforeTargetBuyQuantity
                              ? 'font-semibold text-primary'
                              : ''
                          }`}
                        >
                          {formatQuantity(preview.afterTargetBuyQuantity ?? 0)}
                        </td>
                      </tr>
                    )}
                    {preview.beforeTargetSellQuantity !== null && (
                      <tr>
                        <td className="py-1.5 pr-3 text-muted-foreground">
                          {copy.preview.targetSellQuantity}
                        </td>
                        <td className="py-1.5 pr-3 tabular-nums">
                          {formatQuantity(preview.beforeTargetSellQuantity)}
                        </td>
                        <td
                          className={`py-1.5 tabular-nums ${
                            preview.afterTargetSellQuantity !== preview.beforeTargetSellQuantity
                              ? 'font-semibold text-primary'
                              : ''
                          }`}
                        >
                          {formatQuantity(preview.afterTargetSellQuantity ?? 0)}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{copy.preview.noMutationNote}</p>
            )}
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={dismissMutation.isPending || approveMutation.isPending}
              onClick={handleDismiss}
            >
              <XCircle className="mr-1.5 h-3.5 w-3.5" />
              {copy.actions.dismiss}
            </Button>
            <Button type="button" size="sm" disabled={!canApprove} onClick={handleApprove}>
              {approveMutation.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
              )}
              {approveMutation.isPending ? copy.actions.applying : copy.actions.approveAndApply}
            </Button>
          </div>
        </div>
      )}

      {/* Approved summary */}
      {event.status === 'APPROVED' && event.appliedAction && (
        <div className="mt-3 rounded-lg border border-green-500/30 bg-green-50/50 px-3 py-2 text-xs text-green-900 dark:bg-green-950/30 dark:text-green-200">
          <p className="font-semibold">{copy.appliedSummary.title}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {event.appliedAction.applyOrder && (
              <li>
                {copy.appliedSummary.orderCreated}: {event.appliedAction.orderType}{' '}
                {event.appliedAction.orderQuantity} ({event.appliedAction.orderDate})
              </li>
            )}
            {event.appliedAction.adjustTargets && event.appliedAction.targetFactor && (
              <li>
                {copy.appliedSummary.targetsScaled} (×{event.appliedAction.targetFactor})
              </li>
            )}
            {event.appliedAction.renameTicker && event.appliedAction.newTicker && (
              <li>
                {copy.appliedSummary.tickerRenamed}: {event.appliedAction.previousTicker} →{' '}
                {event.appliedAction.newTicker}
              </li>
            )}
            {event.appliedAction.addComment && <li>{copy.appliedSummary.commentSaved}</li>}
            {!event.appliedAction.applyOrder &&
              !event.appliedAction.adjustTargets &&
              !event.appliedAction.renameTicker &&
              !event.appliedAction.addComment && <li>{copy.appliedSummary.commentOnly}</li>}
          </ul>
        </div>
      )}

      {/* Dismissed reopen action */}
      {event.status === 'DISMISSED' && (
        <div className="mt-3 flex justify-end border-t pt-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={reopenMutation.isPending}
            onClick={handleReopen}
          >
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
            {copy.actions.reopen}
          </Button>
        </div>
      )}
    </article>
  );
}
