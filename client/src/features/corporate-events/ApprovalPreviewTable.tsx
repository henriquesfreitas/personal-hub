import React from 'react';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import { formatNullableCurrency } from '@/lib/format';
import { formatQuantity } from '@/lib/utils';
import type { ApprovalPreviewResult } from './approval-preview';

export function ApprovalPreviewTable({
  preview,
  language,
}: {
  preview: ApprovalPreviewResult;
  language: AppLanguage;
}): React.JSX.Element {
  const copy = corporateEventsCopy[language];

  return (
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
                <td className="py-1.5 pr-3 text-muted-foreground">{copy.preview.averagePrice}</td>
                <td className="py-1.5 pr-3 tabular-nums">
                  {formatNullableCurrency(preview.beforeAveragePrice, 'pt')}
                </td>
                <td
                  className={`py-1.5 tabular-nums ${
                    preview.afterAveragePrice !== preview.beforeAveragePrice
                      ? 'font-semibold text-primary'
                      : ''
                  }`}
                >
                  {formatNullableCurrency(preview.afterAveragePrice, 'pt')}
                </td>
              </tr>
              {preview.beforeTargetBuyPrice !== null && (
                <tr>
                  <td className="py-1.5 pr-3 text-muted-foreground">
                    {copy.preview.targetBuyPrice}
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums">
                    {formatNullableCurrency(preview.beforeTargetBuyPrice, 'pt')}
                  </td>
                  <td
                    className={`py-1.5 tabular-nums ${
                      preview.afterTargetBuyPrice !== preview.beforeTargetBuyPrice
                        ? 'font-semibold text-primary'
                        : ''
                    }`}
                  >
                    {formatNullableCurrency(preview.afterTargetBuyPrice, 'pt')}
                  </td>
                </tr>
              )}
              {preview.beforeTargetSellPrice !== null && (
                <tr>
                  <td className="py-1.5 pr-3 text-muted-foreground">
                    {copy.preview.targetSellPrice}
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums">
                    {formatNullableCurrency(preview.beforeTargetSellPrice, 'pt')}
                  </td>
                  <td
                    className={`py-1.5 tabular-nums ${
                      preview.afterTargetSellPrice !== preview.beforeTargetSellPrice
                        ? 'font-semibold text-primary'
                        : ''
                    }`}
                  >
                    {formatNullableCurrency(preview.afterTargetSellPrice, 'pt')}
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
  );
}
