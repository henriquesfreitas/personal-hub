import React from 'react';
import { ChevronDown, ChevronRight, History, RotateCcw, Trash2, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { promotionsCopy, type PromotionsLanguage } from '@/i18n/promotions';
import { formatCurrency, formatDate } from '@/lib/format';
import { safeHttpUrl } from '@/lib/safe-url';
import type { PromotionWatch } from '@/types/promotion';

interface PromotionHistorySectionProps {
  title: string;
  icon: LucideIcon;
  watches: PromotionWatch[];
  expanded: boolean;
  variant: 'bought' | 'archived';
  language: PromotionsLanguage;
  onToggle: () => void;
  onHistory: (watch: PromotionWatch) => void;
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
}

export function PromotionHistorySection({
  title,
  icon: Icon,
  watches,
  expanded,
  variant,
  language,
  onToggle,
  onHistory,
  onRestore,
  onDelete,
}: PromotionHistorySectionProps): React.JSX.Element {
  const copy = promotionsCopy[language];

  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm sm:p-6">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between text-left text-base font-semibold"
      >
        <span className="flex items-center gap-2">
          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <Icon className="h-4 w-4 text-muted-foreground" />
          {title} ({watches.length})
        </span>
      </button>

      {expanded && (
        <div className="mt-4 grid gap-3">
          {watches.length === 0 ? (
            <p className="text-sm text-muted-foreground">{copy.noHistorySection}</p>
          ) : (
            watches.map((watch) => {
              const safeUrl = safeHttpUrl(watch.url);
              return (
                <div
                  key={watch.id}
                  className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {safeUrl ? (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium hover:underline"
                        >
                          {watch.name}
                        </a>
                      ) : (
                        <span className="font-medium">{watch.name}</span>
                      )}
                      <Badge variant="outline">{copy.stores[watch.store]}</Badge>
                    </div>
                    <div className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
                      {variant === 'bought' && watch.boughtPrice !== null && (
                        <span>
                          {copy.boughtForLabel}: {formatCurrency(watch.boughtPrice, language)}
                        </span>
                      )}
                      {variant === 'bought' && watch.boughtAt && (
                        <span>
                          {copy.boughtAtLabel}:{' '}
                          {formatDate(watch.boughtAt, language, { dateStyle: 'medium' })}
                        </span>
                      )}
                      <span>
                        {copy.targetLabel}: {formatCurrency(watch.targetPrice, language)}
                      </span>
                      {variant === 'archived' && watch.lowestPrice !== null && (
                        <span>
                          {copy.lowestLabel}: {formatCurrency(watch.lowestPrice, language)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => { onHistory(watch); }}>
                      <History className="mr-1.5 h-3.5 w-3.5" />
                      {copy.history}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => { onRestore(watch.id); }}>
                      <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                      {copy.restore}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:text-destructive"
                      onClick={() => { onDelete(watch.id); }}
                      aria-label={copy.delete}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
