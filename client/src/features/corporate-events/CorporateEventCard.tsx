import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  useApproveCorporateEvent,
  useDismissCorporateEvent,
  useReopenCorporateEvent,
} from '@/hooks/useCorporateEvents';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import { safeHttpUrl } from '@/lib/safe-url';
import type {
  ApproveCorporateEventPayload,
  CorporateEventItem,
} from '@/types/corporate-event';
import { computeApprovalPreview, parsePositiveInput } from './approval-preview';
import { ApprovalPreviewTable } from './ApprovalPreviewTable';
import { CorporateEventActionCallout } from './CorporateEventActionCallout';
import { CorporateEventStockChangeTopic } from './CorporateEventStockChangeTopic';

export function CorporateEventCard({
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
  const safeSourceUrl = safeHttpUrl(event.sourceUrl);
  const isArchived = event.investment.archivedAt !== null;
  const updates = event.updates ?? [];
  const hasMultipleUpdates = updates.length > 1;
  const [showAllUpdates, setShowAllUpdates] = useState<boolean>(false);
  const visibleUpdates = showAllUpdates ? updates : updates.slice(0, 3);
  const hiddenUpdatesCount = Math.max(0, updates.length - visibleUpdates.length);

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
    applyOrder &&
    (parsedOrderQty === null || !/^\d{4}-\d{2}-\d{2}$/.test(orderDate) || missingBonusCost);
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
            {hasMultipleUpdates && (
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                {copy.updatesCountBadge(updates.length)}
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

      <p className="mt-2.5 whitespace-pre-line text-sm leading-relaxed text-foreground/90">
        {event.summary}
      </p>

      <CorporateEventStockChangeTopic event={event} language={language} />

      <CorporateEventActionCallout event={event} language={language} />

      {hasMultipleUpdates && (
        <div className="mt-3 rounded-lg border bg-muted/25 px-3 py-2.5 text-xs">
          <p className="font-semibold text-foreground">{copy.updatesSectionTitle}</p>
          <ul className="mt-2 space-y-1.5">
            {visibleUpdates.map((update, index) => {
              const safeUpdateUrl = safeHttpUrl(update.sourceUrl);
              return (
                <li
                  key={update.fingerprint}
                  className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 border-l-2 border-primary/30 pl-2.5"
                >
                  <div className="min-w-0 flex-1">
                    {update.date && (
                      <span className="mr-1.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                        {update.date}
                      </span>
                    )}
                    {index === 0 && (
                      <span className="mr-1.5 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                        {copy.latestUpdateBadge}
                      </span>
                    )}
                    <span className="text-foreground/90">{update.summary || update.title}</span>
                  </div>
                  {safeUpdateUrl && (
                    <a
                      href={safeUpdateUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-primary hover:underline"
                    >
                      {copy.openSource}
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
          {(hiddenUpdatesCount > 0 || showAllUpdates) && (
            <button
              type="button"
              onClick={() => {
                setShowAllUpdates((prev) => !prev);
              }}
              className="mt-2 text-[11px] font-medium text-primary hover:underline"
            >
              {showAllUpdates
                ? copy.hideEarlierUpdates
                : copy.showEarlierUpdates(hiddenUpdatesCount)}
            </button>
          )}
        </div>
      )}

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

          <div className="grid gap-3 rounded-lg bg-muted/35 p-3 text-sm">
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
                    rows={5}
                    maxLength={10000}
                    className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs leading-relaxed"
                  />
                </div>
              )}
            </div>
          </div>

          <ApprovalPreviewTable preview={preview} language={language} />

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
