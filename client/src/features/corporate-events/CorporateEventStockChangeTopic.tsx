import React from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import type {
  CorporateEventItem,
  CorporateEventStockChangeLikelihood,
} from '@/types/corporate-event';
import { resolveClientStockChangeAssessment } from './action-guidance';

const LIKELIHOOD_BADGE_STYLES: Readonly<Record<CorporateEventStockChangeLikelihood, string>> = {
  LIKELY: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
  POSSIBLE: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  UNLIKELY: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
};

export function CorporateEventStockChangeTopic({
  event,
  language,
}: {
  event: CorporateEventItem;
  language: AppLanguage;
}): React.JSX.Element {
  const copy = corporateEventsCopy[language].stockChange;
  const assessment = resolveClientStockChangeAssessment(event, language);

  return (
    <div
      data-stock-change={assessment.likelihood}
      className="mt-3 flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs leading-relaxed"
    >
      <ArrowLeftRight
        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-foreground">{copy.topicTitle}:</span>
          <span
            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${LIKELIHOOD_BADGE_STYLES[assessment.likelihood]}`}
          >
            {copy.labels[assessment.likelihood]}
          </span>
        </div>
        <p className="mt-0.5 text-muted-foreground">{assessment.summary}</p>
      </div>
    </div>
  );
}
