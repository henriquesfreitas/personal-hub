import React from 'react';
import { AlertOctagon, AlertTriangle, Info } from 'lucide-react';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import type { CorporateEventActionSeverity, CorporateEventItem } from '@/types/corporate-event';
import { resolveClientActionGuidance } from './action-guidance';

const SEVERITY_STYLES: Readonly<Record<CorporateEventActionSeverity, string>> = {
  HIGH: 'border-destructive/50 bg-destructive/10 text-destructive',
  MEDIUM:
    'border-amber-500/40 bg-amber-50/75 text-amber-950 dark:border-amber-500/35 dark:bg-amber-950/35 dark:text-amber-200',
  LOW: 'border-border bg-muted/40 text-muted-foreground',
};

export function CorporateEventActionCallout({
  event,
  language,
}: {
  event: CorporateEventItem;
  language: AppLanguage;
}): React.JSX.Element {
  const copy = corporateEventsCopy[language];
  const guidance = resolveClientActionGuidance(event, language);
  const label = copy.actionCallout.labels[guidance.severity];

  const Icon =
    guidance.severity === 'HIGH'
      ? AlertOctagon
      : guidance.severity === 'MEDIUM'
        ? AlertTriangle
        : Info;

  return (
    <div
      data-severity={guidance.severity}
      className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed ${SEVERITY_STYLES[guidance.severity]}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0">
        <span className="font-semibold">{label}:</span> {guidance.message}
      </p>
    </div>
  );
}
