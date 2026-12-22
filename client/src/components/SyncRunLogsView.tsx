import React from 'react';
import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

export type SyncLogStatus = 'OK' | 'WARNING' | 'ERROR' | 'BLOCKED' | 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'RUNNING';

export interface SyncRunLogsColumn<TLog> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  className?: string;
  render: (log: TLog) => React.ReactNode;
}

export function SyncSourceStatusBadge({
  status,
  label,
}: {
  status: SyncLogStatus;
  label: string;
}): React.JSX.Element {
  if (status === 'OK' || status === 'SUCCESS') {
    return (
      <Badge
        variant="secondary"
        className="gap-1 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
      >
        <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  if (status === 'BLOCKED') {
    return (
      <Badge variant="destructive" className="gap-1">
        <ShieldAlert aria-hidden="true" className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  if (status === 'WARNING' || status === 'PARTIAL') {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-amber-500/50 text-amber-700 dark:text-amber-300"
      >
        <AlertTriangle aria-hidden="true" className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  if (status === 'RUNNING') {
    return (
      <Badge variant="secondary" className="gap-1 bg-blue-600/15 text-blue-700 dark:text-blue-300">
        <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
        {label}
      </Badge>
    );
  }
  return (
    <Badge variant="destructive" className="gap-1">
      <XCircle aria-hidden="true" className="h-3 w-3" />
      {label}
    </Badge>
  );
}

export interface SyncRunLogsIssuesProps {
  errorMessage?: string | null;
  extraMessage?: string | null;
  limitations: readonly string[];
  limitationsHeading: string;
}

export function SyncRunLogsIssues({
  errorMessage,
  extraMessage,
  limitations,
  limitationsHeading,
}: SyncRunLogsIssuesProps): React.JSX.Element | null {
  const showExtra =
    Boolean(extraMessage) && !limitations.some((item) => extraMessage && item.includes(extraMessage));
  const hasAny = Boolean(errorMessage) || showExtra || limitations.length > 0;
  if (!hasAny) return null;

  return (
    <div className="space-y-2">
      {errorMessage && (
        <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive">
          {errorMessage}
        </p>
      )}
      {(limitations.length > 0 || showExtra) && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200">
          <p className="mb-1 font-semibold">{limitationsHeading}</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {showExtra && <li>{extraMessage}</li>}
            {limitations.map((limitation, idx) => (
              <li key={idx}>{limitation}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export interface SyncRunLogsTableProps<TLog extends { id: string }> {
  logs: readonly TLog[];
  columns: readonly SyncRunLogsColumn<TLog>[];
}

/**
 * Shared responsive source-log table reused across Streaming, Corporate Events,
 * and Concursos sync log views.
 */
export function SyncRunLogsTable<TLog extends { id: string }>({
  logs,
  columns,
}: SyncRunLogsTableProps<TLog>): React.JSX.Element | null {
  if (logs.length === 0) return null;

  return (
    <div className="overflow-x-auto rounded-md border border-border bg-card">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-border bg-muted/50 text-muted-foreground">
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                className={`px-3 py-2 font-medium ${column.align === 'right' ? 'text-right' : ''} ${column.className ?? ''}`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/70">
          {logs.map((log) => (
            <tr key={log.id} className="hover:bg-muted/30">
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={`px-3 py-2 ${column.align === 'right' ? 'text-right tabular-nums' : ''} ${column.className ?? ''}`}
                >
                  {column.render(log)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
