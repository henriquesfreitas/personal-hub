import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ThemeProvider,
  applyInitialTheme,
  getStoredTheme,
  useTheme,
} from '@/contexts/theme-context';
import { ThemeToggle } from '@/components/ThemeToggle';

interface MockMatchMediaController {
  setMatches: (nextMatches: boolean) => void;
}

function mockMatchMedia(initialMatches: boolean): MockMatchMediaController {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  const mediaQueryList = {
    media: '(prefers-color-scheme: dark)',
    get matches() {
      return matches;
    },
    onchange: null,
    addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === 'change' && typeof listener === 'function') {
        listeners.add(listener as (event: MediaQueryListEvent) => void);
      }
    }),
    removeEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === 'change' && typeof listener === 'function') {
        listeners.delete(listener as (event: MediaQueryListEvent) => void);
      }
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(() => mediaQueryList),
  });

  return {
    setMatches(nextMatches: boolean) {
      matches = nextMatches;
      const event = {
        matches: nextMatches,
        media: '(prefers-color-scheme: dark)',
      } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

function ThemeStatusProbe(): React.JSX.Element {
  const { theme, resolvedTheme } = useTheme();
  return (
    <div>
      <span data-testid="theme-preference">{theme}</span>
      <span data-testid="resolved-theme">{resolvedTheme}</span>
    </div>
  );
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: originalMatchMedia,
  });
});

describe('theme-context and ThemeToggle', () => {
  it('defaults to system theme and follows OS prefers-color-scheme', () => {
    const media = mockMatchMedia(true);

    expect(getStoredTheme()).toBe('system');
    applyInitialTheme();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    render(
      <ThemeProvider>
        <ThemeStatusProbe />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('theme-preference')).toHaveTextContent('system');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('dark');
    expect(window.localStorage.getItem('finance-manager-theme')).toBe('system');

    act(() => {
      media.setMatches(false);
    });

    expect(screen.getByTestId('theme-preference')).toHaveTextContent('system');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('ignores OS changes when explicitly set to light or dark, and re-syncs when returning to system', async () => {
    const user = userEvent.setup();
    const media = mockMatchMedia(false);
    window.localStorage.setItem('finance-manager-theme', 'dark');

    render(
      <ThemeProvider>
        <ThemeStatusProbe />
        <ThemeToggle />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('theme-preference')).toHaveTextContent('dark');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');

    act(() => {
      media.setMatches(true);
    });
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('dark');

    // Switch to light via dropdown menu
    await user.click(screen.getByRole('button', { name: 'Theme: Dark' }));
    const menu = screen.getByRole('menu', { name: 'Theme' });
    expect(within(menu).getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');

    await user.click(within(menu).getByRole('menuitemradio', { name: 'Light' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByTestId('theme-preference')).toHaveTextContent('light');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem('finance-manager-theme')).toBe('light');

    // Switch to system via dropdown menu — should immediately resolve to OS dark
    await user.click(screen.getByRole('button', { name: 'Theme: Light' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'System' }));
    expect(screen.getByTestId('theme-preference')).toHaveTextContent('system');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('finance-manager-theme')).toBe('system');
  });

  it('closes the compact dropdown menu on Escape and outside click', async () => {
    const user = userEvent.setup();
    mockMatchMedia(false);

    render(
      <ThemeProvider>
        <button type="button">Outside target</button>
        <ThemeToggle />
      </ThemeProvider>,
    );

    const trigger = screen.getByRole('button', { name: 'Theme: System' });
    await user.click(trigger);
    expect(screen.getByRole('menu', { name: 'Theme' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    expect(screen.getByRole('menu', { name: 'Theme' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Outside target' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('renders localized segmented buttons in showLabel mode', async () => {
    const user = userEvent.setup();
    mockMatchMedia(true);

    render(
      <ThemeProvider>
        <ThemeStatusProbe />
        <ThemeToggle
          showLabel
          themeLabel="Tema"
          lightLabel="Claro"
          darkLabel="Escuro"
          systemLabel="Sistema"
        />
      </ThemeProvider>,
    );

    const group = screen.getByRole('group', { name: 'Tema' });
    expect(within(group).getByRole('button', { name: 'Sistema' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'Claro' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(group).getByRole('button', { name: 'Escuro' })).toHaveAttribute('aria-pressed', 'false');

    await user.click(within(group).getByRole('button', { name: 'Claro' }));
    expect(within(group).getByRole('button', { name: 'Claro' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('light');

    await user.click(within(group).getByRole('button', { name: 'Escuro' }));
    expect(within(group).getByRole('button', { name: 'Escuro' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('dark');
  });

  it('falls back safely to light when matchMedia is unavailable and syncs storage events', () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });

    render(
      <ThemeProvider>
        <ThemeStatusProbe />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('theme-preference')).toHaveTextContent('system');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('light');
    expect(document.documentElement.dataset.theme).toBe('light');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'finance-manager-theme',
          newValue: 'dark',
        }),
      );
    });

    expect(screen.getByTestId('theme-preference')).toHaveTextContent('dark');
    expect(screen.getByTestId('resolved-theme')).toHaveTextContent('dark');
  });
});
