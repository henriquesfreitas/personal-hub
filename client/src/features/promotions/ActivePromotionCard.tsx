import React from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  History,
  Loader2,
  Pencil,
  RefreshCw,
  ShoppingBag,
  Ticket,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { promotionsCopy, type PromotionsLanguage } from '@/i18n/promotions';
import { formatCurrency, formatDateTime } from '@/lib/format';
import { safeHttpUrl } from '@/lib/safe-url';
import type { PromotionFetchStatus, PromotionWatch } from '@/types/promotion';

function fetchStatusBadgeVariant(
  status: PromotionFetchStatus,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'OK') return 'secondary';
  if (status === 'BLOCKED' || status === 'ERROR') return 'destructive';
  return 'outline';
}

interface ActivePromotionCardProps {
  watch: PromotionWatch;
  language: PromotionsLanguage;
  isCheckingThis: boolean;
  isCheckAllPending: boolean;
  copiedCodeKey: string | null;
  onCheckOne: (id: string) => void;
  onHistory: (watch: PromotionWatch) => void;
  onEdit: (watch: PromotionWatch) => void;
  onMarkBought: (watch: PromotionWatch) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
  onCopyCouponCode: (matchId: string, code: string) => void;
}

export function ActivePromotionCard({
  watch,
  language,
  isCheckingThis,
  isCheckAllPending,
  copiedCodeKey,
  onCheckOne,
  onHistory,
  onEdit,
  onMarkBought,
  onArchive,
  onDelete,
  onCopyCouponCode,
}: ActivePromotionCardProps): React.JSX.Element {
  const copy = promotionsCopy[language];
  const diffPercent =
    watch.currentPrice !== null && watch.targetPrice > 0
      ? ((watch.currentPrice - watch.targetPrice) / watch.targetPrice) * 100
      : null;
  const safeWatchUrl = safeHttpUrl(watch.url);
  const probableCoupons = (watch.coupons ?? []).filter((coupon) => coupon.confidence !== 'LOW');

  return (
    <article
      className={`rounded-lg border p-4 transition-colors ${
        watch.isTargetReached ? 'border-emerald-500/60 bg-emerald-500/5' : 'bg-background/50'
      }`}
    >
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {safeWatchUrl ? (
              <a
                href={safeWatchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-semibold text-foreground hover:text-primary hover:underline"
                title={copy.openLink}
              >
                <span className="truncate">{watch.name}</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              </a>
            ) : (
              <span className="truncate font-semibold text-foreground">{watch.name}</span>
            )}
            <Badge variant="outline">{copy.stores[watch.store]}</Badge>
            {watch.isTargetReached && (
              <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
                <CheckCircle2 className="mr-1 h-3 w-3" />
                {copy.targetReachedBadge}
              </Badge>
            )}
            <Badge
              variant={fetchStatusBadgeVariant(watch.lastFetchStatus)}
              title={
                watch.lastFetchStatus === 'BLOCKED'
                  ? copy.blockedHint
                  : (watch.lastFetchError ?? undefined)
              }
            >
              {copy.fetchStatuses[watch.lastFetchStatus]}
            </Badge>
          </div>

          {watch.notes && <p className="text-xs text-muted-foreground">{watch.notes}</p>}

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
            <span>
              <span className="text-muted-foreground">{copy.currentLabel}: </span>
              <strong
                className={
                  watch.isTargetReached ? 'text-emerald-600 dark:text-emerald-400' : ''
                }
              >
                {watch.currentPrice !== null
                  ? formatCurrency(watch.currentPrice, language)
                  : copy.unavailable}
              </strong>
              {diffPercent !== null && (
                <span
                  className={`ml-1.5 text-xs ${
                    diffPercent <= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-muted-foreground'
                  }`}
                >
                  ({diffPercent > 0 ? '+' : ''}
                  {diffPercent.toFixed(1)}%)
                </span>
              )}
            </span>
            <span>
              <span className="text-muted-foreground">{copy.targetLabel}: </span>
              <strong>{formatCurrency(watch.targetPrice, language)}</strong>
            </span>
            <span>
              <span className="text-muted-foreground">{copy.lowestLabel}: </span>
              <span>
                {watch.lowestPrice !== null
                  ? formatCurrency(watch.lowestPrice, language)
                  : copy.unavailable}
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>
              {copy.lastCheckedLabel}:{' '}
              {watch.lastCheckedAt
                ? formatDateTime(watch.lastCheckedAt, language)
                : copy.neverChecked}
            </span>
            {watch.lastFetchProvider && <span>({watch.lastFetchProvider})</span>}
          </div>

          {watch.lastFetchStatus === 'BLOCKED' && (
            <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                {watch.lastFetchError ?? copy.blockedHint} — {copy.blockedHint}
              </span>
            </p>
          )}
          {watch.lastFetchStatus === 'ERROR' && watch.lastFetchError && (
            <p className="text-xs text-destructive">{watch.lastFetchError}</p>
          )}

          {probableCoupons.length > 0 && (
            <div className="mt-2 space-y-2 rounded-md border border-dashed border-primary/30 bg-primary/5 p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                <Ticket className="h-3.5 w-3.5 shrink-0" />
                <span>{copy.couponsSectionTitle(probableCoupons.length)}</span>
              </div>
              <ul className="space-y-2">
                {probableCoupons.map((coupon) => {
                  const isCopied = copiedCodeKey === coupon.id;
                  const couponCode = coupon.code;
                  const safeCouponUrl = safeHttpUrl(coupon.sourceUrl);
                  const confidenceLabel = copy.couponConfidenceLabels[coupon.confidence];
                  return (
                    <li
                      key={coupon.id}
                      className="flex flex-col gap-1.5 rounded border bg-background/80 p-2 text-xs sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {couponCode ? (
                            <button
                              type="button"
                              onClick={() => { onCopyCouponCode(coupon.id, couponCode); }}
                              className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-xs font-semibold text-primary hover:bg-primary/20"
                              title={copy.couponCopyCode}
                            >
                              <span>{couponCode}</span>
                              {isCopied ? (
                                <Check className="h-3 w-3" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          ) : (
                            <Badge variant="outline" className="text-[11px]">
                              {copy.couponLinkOnly}
                            </Badge>
                          )}
                          <Badge variant="secondary" className="text-[11px]">
                            {copy.couponSources[coupon.source]}
                          </Badge>
                          {confidenceLabel && (
                            <Badge
                              variant={coupon.confidence === 'HIGH' ? 'secondary' : 'outline'}
                              className={
                                coupon.confidence === 'HIGH'
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-[11px] text-emerald-700 dark:text-emerald-300'
                                  : 'text-[11px]'
                              }
                            >
                              {confidenceLabel}
                            </Badge>
                          )}
                          {coupon.estimatedPrice !== null && (
                            <Badge
                              variant={coupon.reachesTarget ? 'default' : 'outline'}
                              className={
                                coupon.reachesTarget
                                  ? 'bg-emerald-600 text-[11px] text-white hover:bg-emerald-600'
                                  : 'text-[11px]'
                              }
                            >
                              {copy.couponEstPrice}{' '}
                              {formatCurrency(coupon.estimatedPrice, language)}
                              {coupon.reachesTarget ? ` · ${copy.couponReachesTarget}` : ''}
                            </Badge>
                          )}
                        </div>
                        {safeCouponUrl ? (
                          <a
                            href={safeCouponUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary hover:underline"
                            title={copy.couponOpenSource}
                          >
                            <span>{coupon.title}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ) : (
                          <span className="font-medium text-foreground">{coupon.title}</span>
                        )}
                        {coupon.aiReason && (
                          <p className="text-[11px] text-muted-foreground">{coupon.aiReason}</p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={isCheckingThis || isCheckAllPending}
            onClick={() => { onCheckOne(watch.id); }}
          >
            {isCheckingThis ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            )}
            {isCheckingThis ? copy.checking : copy.checkNow}
          </Button>
          <Button variant="outline" size="sm" onClick={() => { onHistory(watch); }}>
            <History className="mr-1.5 h-3.5 w-3.5" />
            {copy.history}
          </Button>
          <Button variant="outline" size="sm" onClick={() => { onEdit(watch); }}>
            <Pencil className="mr-1.5 h-3.5 w-3.5" />
            {copy.edit}
          </Button>
          <Button variant="outline" size="sm" onClick={() => { onMarkBought(watch); }}>
            <ShoppingBag className="mr-1.5 h-3.5 w-3.5" />
            {copy.markBought}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => { onArchive(watch.id); }}
            aria-label={copy.archive}
            title={copy.archive}
          >
            <Archive className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={() => { onDelete(watch.id); }}
            aria-label={copy.delete}
            title={copy.delete}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </article>
  );
}
