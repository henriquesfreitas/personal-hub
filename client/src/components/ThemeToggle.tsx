import { Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTheme } from '@/contexts/theme-context';

interface ThemeToggleProps {
  onHeader?: boolean;
  showLabel?: boolean;
  lightLabel?: string;
  darkLabel?: string;
  className?: string;
}

export function ThemeToggle({
  onHeader = false,
  showLabel = false,
  lightLabel = 'Light mode',
  darkLabel = 'Dark mode',
  className,
}: ThemeToggleProps): React.JSX.Element {
  const { theme, toggleTheme } = useTheme();
  const nextTheme = theme === 'light' ? 'dark' : 'light';
  const nextThemeLabel = nextTheme === 'dark' ? darkLabel : lightLabel;

  if (showLabel) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={toggleTheme}
        aria-label={`Switch to ${nextTheme} theme`}
        className={`h-10 w-full justify-start gap-2.5 rounded-xl border-border/80 bg-background/70 px-3 text-sm font-medium text-foreground hover:bg-accent ${className ?? ''}`}
      >
        {theme === 'light' ? (
          <Moon aria-hidden="true" className="h-4 w-4 text-primary" />
        ) : (
          <Sun aria-hidden="true" className="h-4 w-4 text-amber-400" />
        )}
        <span>{nextThemeLabel}</span>
      </Button>
    );
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={toggleTheme}
      aria-label={`Switch to ${nextTheme} theme`}
      title={`Switch to ${nextTheme} theme`}
      className={`${onHeader
        ? 'h-9 w-9 shrink-0 rounded-lg text-white hover:bg-white/15 hover:text-white'
        : 'shrink-0 border bg-card text-foreground shadow-sm hover:bg-accent hover:text-accent-foreground'} ${className ?? ''}`}
    >
      {theme === 'light' ? <Moon aria-hidden="true" className="h-4 w-4" /> : <Sun aria-hidden="true" className="h-4 w-4" />}
    </Button>
  );
}
