import React from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useCorporateEventRuns } from '@/hooks/useCorporateEvents';
import type { AppLanguage } from '@/i18n/language';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import { formatDateTime } from '@/lib/format';
import type { CorporateEventCheckRun } from '@/types/corporate-event';

export interface CorporateEventRunLogsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: AppLanguage;
  isChecking: boolean;
  onCheckNow: () => void;
}

function formatRunDateTime(iso: string): string {
  return formatDateTime(iso, 'pt', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusBadgeClass(status: string): string {
  if (status === 'SUCCESS' || status === 'OK') {
    return 'bg-green-500/15 text-green-700 dark:text-green-400';
  }
  if (status === 'PARTIAL' || status === 'WARNING') {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
  }
  if (status === 'FAILED' || status === 'ERROR') {
    return 'bg-destructive/15 text-destructive';
  }
  return 'bg-muted text-muted-foreground';
}

export function CorporateEventRunLogsDialog({
  open,
  onOpenChange,
  language,
  isChecking,
  onCheckNow,
}: CorporateEventRunLogsDialogProps): React.JSX.Element {
  const copy = corporateEventsCopy[language];
  const { data, isLoading, isError, error } = useCorporateEventRuns(open);
  const runs = data?.runs ?? [];

  function triggerLabel(trigger: CorporateEventCheckRun['trigger']): string {
    if (trigger === 'SCHEDULED') return copy.runLogs.triggerScheduled;
    if (trigger === 'TELEGRAM') return copy.runLogs.triggerTelegram;
    return copy.runLogs.triggerManual;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[900px]">
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-2 pr-8">
            <div>
              <DialogTitle>{copy.runLogs.title}</DialogTitle>
              <DialogDescription className="mt-1">{copy.runLogs.description}</DialogDescription>
            </div>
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
          </div>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          {isLoading ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading…
            </div>
          ) : isError ? (
            <p className="py-6 text-center text-sm text-destructive" role="alert">
              {error.message}
            </p>
          ) : runs.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{copy.runLogs.empty}</p>
          ) : (
            runs.map((run) => (
              <section key={run.id} className="rounded-xl border bg-card p-3.5 text-xs shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-md px-2 py-0.5 font-semibold ${statusBadgeClass(run.status)}`}>
                      {run.status}
                    </span>
                    <span className="rounded-md bg-muted px-2 py-0.5 font-medium">
                      {triggerLabel(run.trigger)}
                    </span>
                    <span className="text-muted-foreground">{formatRunDateTime(run.startedAt)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
                    <span>
                      {copy.runLogs.tickersChecked}: <strong>{run.tickersCheckedCount}</strong>
                    </span>
                    <span>
                      {copy.runLogs.rawEvents}: <strong>{run.rawEventsFetchedCount}</strong>
                    </span>
                    <span>
                      {copy.runLogs.newAlerts}: <strong>{run.newAlertsCount}</strong>
                    </span>
                    <span>
                      {copy.runLogs.aiModel}:{' '}
                      <strong>
                        {run.aiStatus}
                        {run.aiModel ? ` (${run.aiModel})` : ''}
                      </strong>
                    </span>
                    {run.telegramNotified && (
                      <span className="rounded bg-blue-500/15 px-1.5 py-0.5 font-medium text-blue-700 dark:text-blue-300">
                        {copy.runLogs.telegramSent}
                      </span>
                    )}
                  </div>
                </div>

                {run.errorMessage && (
                  <p className="mt-2 rounded bg-destructive/10 px-2.5 py-1.5 text-destructive">
                    {run.errorMessage}
                  </p>
                )}

                {run.limitations.length > 0 && (
                  <div className="mt-2 rounded bg-amber-500/10 px-2.5 py-1.5 text-amber-900 dark:text-amber-200">
                    <p className="font-semibold">{copy.runLogs.limitations}:</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {run.limitations.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {run.sourceLogs.length > 0 && (
                  <div className="mt-3 overflow-x-auto rounded-md border">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-muted/50 text-muted-foreground">
                        <tr>
                          <th className="px-2.5 py-1.5 font-medium">{copy.runLogs.sourceCol}</th>
                          <th className="px-2.5 py-1.5 font-medium">{copy.runLogs.statusCol}</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">
                            {copy.runLogs.fetchedCol}
                          </th>
                          <th className="px-2.5 py-1.5 text-right font-medium">
                            {copy.runLogs.matchedCol}
                          </th>
                          <th className="px-2.5 py-1.5 text-right font-medium">
                            {copy.runLogs.durationCol}
                          </th>
                          <th className="px-2.5 py-1.5 font-medium">{copy.runLogs.notesCol}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {run.sourceLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="px-2.5 py-1.5 font-medium">{log.sourceName}</td>
                            <td className="px-2.5 py-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 font-semibold ${statusBadgeClass(log.status)}`}
                              >
                                {log.status}
                                {log.httpStatus ? ` (${String(log.httpStatus)})` : ''}
                              </span>
                            </td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums">
                              {log.itemsFetched}
                            </td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums">
                              {log.eventsMatched}
                            </td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums">
                              {log.durationMs}ms
                            </td>
                            <td className="px-2.5 py-1.5 text-muted-foreground">
                              {log.errorMessage ?? log.warningMessage ?? '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
