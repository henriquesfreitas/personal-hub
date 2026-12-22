import React, { useState, useRef, useEffect } from 'react';
import { formatCurrency } from '@/lib/format';

interface EditablePriceCellProps {
  /** Current stored value (null = not set). */
  value: number | null;
  /** Called with the new value when the user commits. Null means clear the target. */
  onSave: (value: number | null) => void;
  /** Whether a save is in-flight (disables input). */
  isPending?: boolean;
  /** Extra class names applied to the wrapper span when in display mode. */
  className?: string;
  /** Accessible label for the edit input, e.g. "Edit Target Sell Price for ITUB3". */
  ariaLabel?: string;
  /** Formats the stored value when idle. Defaults to BRL currency. */
  formatValue?: (value: number) => string;
  /** Numeric input step. Defaults to hundredths for prices. */
  step?: string;
  /** Tooltip shown while idle. */
  title?: string;
}

/**
 * Inline-editable price cell.
 * Shows formatted currency when idle, switches to a numeric input on click.
 * Saves on blur or Enter key; cancels on Escape.
 */
export function EditablePriceCell({
  value,
  onSave,
  isPending = false,
  className = '',
  ariaLabel = 'Edit price target',
  formatValue = (v) => formatCurrency(v, 'pt'),
  step = '0.01',
  title = 'Click to set price target',
}: EditablePriceCellProps): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  function startEditing(): void {
    setDraft(value !== null ? String(value) : '');
    setEditing(true);
  }

  function commit(): void {
    setEditing(false);
    const trimmed = draft.trim();

    if (trimmed === '') {
      onSave(null);
      return;
    }

    const parsed = parseFloat(trimmed.replace(',', '.'));
    if (isNaN(parsed) || parsed <= 0) {
      return;
    }
    onSave(parsed);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter') {
      commit();
    } else if (e.key === 'Escape') {
      setEditing(false);
    }
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="number"
        min="0"
        step={step}
        value={draft}
        onChange={(e) => { setDraft(e.target.value); }}
        onBlur={commit}
        onKeyDown={handleKeyDown}
        disabled={isPending}
        aria-label={ariaLabel}
        className="w-24 rounded border border-input bg-background px-1 py-0 text-right text-[10pt] leading-5 focus:outline-none focus:ring-1 focus:ring-ring"
      />
    );
  }

  return (
    <button
      onClick={startEditing}
      disabled={isPending}
      aria-label={ariaLabel}
      title={title}
      className={`w-full cursor-text text-right text-[10pt] leading-5 hover:underline focus-visible:outline-none focus-visible:underline ${className}`}
    >
      {value !== null ? (
        formatValue(value)
      ) : (
        <span className="text-muted-foreground/40">—</span>
      )}
    </button>
  );
}
