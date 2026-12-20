import { useEffect, useId, useRef, useState } from 'react';
import { Check, Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTheme, type Theme } from '@/contexts/theme-context';

interface ThemeToggleProps {
  onHeader?: boolean;
  showLabel?: boolean;
  themeLabel?: string;
  lightLabel?: string;
  darkLabel?: string;
  systemLabel?: string;
  className?: string;
}

interface ThemeOption {
  value: Theme;
  label: string;
  icon: LucideIcon;
}

export function ThemeToggle({
  onHeader = false,
  showLabel = false,
  themeLabel = 'Theme',
  lightLabel = 'Light',
  darkLabel = 'Dark',
  systemLabel = 'System',
  className,
}: ThemeToggleProps): React.JSX.Element {
  const { theme, setTheme } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();

  const systemOption: ThemeOption = { value: 'system', label: systemLabel, icon: Monitor };
  const options: readonly ThemeOption[] = [
    { value: 'light', label: lightLabel, icon: Sun },
    { value: 'dark', label: darkLabel, icon: Moon },
    systemOption,
  ];

  const activeOption = options.find((option) => option.value === theme) ?? systemOption;
  const ActiveIcon = activeOption.icon;

  useEffect(() => {
    if (!menuOpen) return;

    function handlePointerDown(event: MouseEvent): void {
      if (
        menuRef.current &&
        event.target instanceof Node &&
        !menuRef.current.contains(event.target)
      ) {
        setMenuOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  if (showLabel) {
    return (
      <div
        role="group"
        aria-label={themeLabel}
        className={`grid grid-cols-3 gap-1 rounded-xl border border-border/80 bg-muted/60 p-1 ${className ?? ''}`}
      >
        {options.map((option) => {
          const Icon = option.icon;
          const isSelected = theme === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isSelected}
              onClick={() => {
                setTheme(option.value);
              }}
              className={`flex h-9 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                isSelected
                  ? 'bg-card text-primary shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{option.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div ref={menuRef} className="relative">
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => {
          setMenuOpen((open) => !open);
        }}
        aria-label={`${themeLabel}: ${activeOption.label}`}
        title={`${themeLabel}: ${activeOption.label}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuId}
        className={`${onHeader
          ? 'h-9 w-9 shrink-0 rounded-lg text-white hover:bg-white/15 hover:text-white'
          : 'shrink-0 border bg-card text-foreground shadow-sm hover:bg-accent hover:text-accent-foreground'} ${className ?? ''}`}
      >
        <ActiveIcon aria-hidden="true" className="h-4 w-4" />
      </Button>

      {menuOpen && (
        <div
          id={menuId}
          role="menu"
          aria-label={themeLabel}
          className="absolute right-0 top-full z-50 mt-2 grid min-w-36 gap-0.5 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-xl ring-1 ring-black/5 dark:ring-white/10"
        >
          {options.map((option) => {
            const Icon = option.icon;
            const isSelected = theme === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={isSelected}
                onClick={() => {
                  setTheme(option.value);
                  setMenuOpen(false);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:outline-none ${
                  isSelected ? 'font-semibold text-primary' : 'font-medium text-popover-foreground'
                }`}
              >
                <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                <span className="flex-1">{option.label}</span>
                {isSelected && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
