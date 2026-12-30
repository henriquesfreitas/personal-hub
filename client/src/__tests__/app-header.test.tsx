import React from 'react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppHeader, type AppHeaderLanguage, type InvestmentHeaderAction } from '@/components/AppHeader';
import { ThemeProvider } from '@/contexts/theme-context';
import * as notificationApi from '@/services/notification-api-client';

const mocks = vi.hoisted(() => ({
  logout: vi.fn(),
  admin: {
    id: 'admin-1',
    username: 'admin_finance',
    permissions: ['INVESTMENTS', 'BILLS_CONTROL', 'BUDGET', 'CONCURSOS', 'PROMOTIONS', 'ADMIN'] as string[],
  },
}));

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({
    admin: mocks.admin,
    logout: mocks.logout,
  }),
}));

beforeEach(() => {
  window.localStorage.clear();
  mocks.logout.mockReset().mockResolvedValue(undefined);
  mocks.admin = {
    id: 'admin-1',
    username: 'admin_finance',
    permissions: ['INVESTMENTS', 'BILLS_CONTROL', 'BUDGET', 'CONCURSOS', 'PROMOTIONS', 'ADMIN'],
  };
});

afterEach(() => cleanup());

describe('AppHeader', () => {
  it('renders only permitted routes in desktop nav and mobile drawer and marks the active page', async () => {
    const user = userEvent.setup();
    mocks.admin = {
      id: 'admin-2',
      username: 'amanda',
      permissions: ['BILLS_CONTROL', 'BUDGET'],
    };

    render(
      <MemoryRouter>
        <ThemeProvider>
          <AppHeader activePage="bills-control" />
        </ThemeProvider>
      </MemoryRouter>,
    );

    const desktopNav = screen.getByRole('navigation', { name: 'Main menu' });
    expect(within(desktopNav).getByText('Bills Control').closest('[aria-current="page"]')).not.toBeNull();
    // Assert the exact permitted link list in one ByRole scan instead of repeating negative ByRole lookups.
    const desktopLinks = within(desktopNav).getAllByRole('link');
    expect(desktopLinks).toHaveLength(1);
    expect(desktopLinks[0]).toHaveTextContent('Budgets');
    expect(desktopLinks[0]).toHaveAttribute('href', '/budgets');

    // Open mobile navigation drawer
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    const drawer = screen.getByRole('dialog');
    const mobileNav = within(drawer).getByRole('navigation', { name: 'Navigation menu' });

    expect(within(mobileNav).getByText('Bills Control').closest('[aria-current="page"]')).not.toBeNull();
    const mobileLinks = within(mobileNav).getAllByRole('link');
    expect(mobileLinks).toHaveLength(1);
    expect(mobileLinks[0]).toHaveTextContent('Budgets');
    expect(mobileLinks[0]).toHaveAttribute('href', '/budgets');
    expect(within(drawer).getByText('amanda')).toBeInTheDocument();

    // Close drawer via Close button
    await user.click(within(drawer).getByRole('button', { name: 'Close menu' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens portfolio shortcuts from both the desktop dropdown and the mobile drawer', async () => {
    const user = userEvent.setup();
    const onOpenAllocation = vi.fn();
    const onOpenPlannedBuys = vi.fn();
    const actions: InvestmentHeaderAction[] = [
      { id: 'allocation', label: 'Portfolio Allocation', icon: 'allocation', onSelect: onOpenAllocation },
      { id: 'planned-buys', label: 'Planned Buys', icon: 'planned-buys', onSelect: onOpenPlannedBuys },
    ];

    render(
      <MemoryRouter>
        <ThemeProvider>
          <AppHeader activePage="investments" investmentActions={actions} />
        </ThemeProvider>
      </MemoryRouter>,
    );

    // Desktop dropdown toggle + Escape dismissal + action selection
    const investmentsBtn = screen.getByRole('button', { name: 'Investments' });
    await user.click(investmentsBtn);
    const menu = screen.getByRole('menu', { name: 'Portfolio shortcuts' });
    expect(within(menu).getByRole('menuitem', { name: 'Portfolio Allocation' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    await user.click(investmentsBtn);
    await user.click(screen.getByRole('menuitem', { name: 'Portfolio Allocation' }));
    expect(onOpenAllocation).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    // Mobile drawer shortcuts close the drawer and invoke the action
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    const drawer = screen.getByRole('dialog');
    await user.click(within(drawer).getByRole('button', { name: 'Planned Buys' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(onOpenPlannedBuys).toHaveBeenCalledOnce());
  });

  it('supports switching language from both header select and mobile drawer, and signing out from mobile drawer', async () => {
    const user = userEvent.setup();
    let currentLang: AppHeaderLanguage = 'en';
    const onLanguageChange = vi.fn((next: AppHeaderLanguage) => {
      currentLang = next;
    });

    const { rerender } = render(
      <MemoryRouter>
        <ThemeProvider>
          <AppHeader
            activePage="promotions"
            language={currentLang}
            onLanguageChange={onLanguageChange}
          />
        </ThemeProvider>
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'pt' } });
    expect(onLanguageChange).toHaveBeenCalledWith('pt');

    rerender(
      <MemoryRouter>
        <ThemeProvider>
          <AppHeader
            activePage="promotions"
            language="pt"
            onLanguageChange={onLanguageChange}
          />
        </ThemeProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole('navigation', { name: 'Menu principal' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Abrir menu' }));

    const drawer = screen.getByRole('dialog');
    const mobileNav = within(drawer).getByRole('navigation', { name: 'Menu de navegação' });
    expect(within(mobileNav).getByText('Promoções').closest('[aria-current="page"]')).not.toBeNull();
    expect(within(mobileNav).getByRole('link', { name: 'Investimentos' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Controle de contas' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Orçamentos' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Concursos' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Notícias' })).toHaveAttribute('href', '/news');
    expect(within(mobileNav).getByRole('link', { name: 'Streaming' })).toHaveAttribute('href', '/streaming');

    await user.click(within(drawer).getByRole('button', { name: 'English' }));
    expect(onLanguageChange).toHaveBeenCalledWith('en');

    const themeGroup = within(drawer).getByRole('group', { name: 'Tema' });
    expect(within(themeGroup).getByRole('button', { name: 'Claro' })).toBeInTheDocument();
    expect(within(themeGroup).getByRole('button', { name: 'Escuro' })).toBeInTheDocument();
    expect(within(themeGroup).getByRole('button', { name: 'Sistema' })).toBeInTheDocument();
    await user.click(within(themeGroup).getByRole('button', { name: 'Escuro' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    await user.click(within(themeGroup).getByRole('button', { name: 'Sistema' }));
    expect(window.localStorage.getItem('finance-manager-theme')).toBe('system');

    await user.click(within(drawer).getByRole('button', { name: 'Sair' }));
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());
  });

  it('renders numeric notification badges in desktop nav, mobile drawer, and mobile menu button dot', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ThemeProvider>
          <AppHeader
            activePage="investments"
            investmentActions={[
              { id: 'corporate-events', label: 'Corporate Events', icon: 'corporate-events', badgeCount: 2, onSelect: vi.fn() },
            ]}
            notificationCounts={{
              investments: 2,
              concursos: 1,
              promotions: 120,
              streaming: 3,
            }}
          />
        </ThemeProvider>
      </MemoryRouter>,
    );

    const desktopNav = screen.getByRole('navigation', { name: 'Main menu' });
    expect(within(desktopNav).getByLabelText('2 notifications')).toHaveTextContent('2');
    expect(within(desktopNav).getByLabelText('1 notification')).toHaveTextContent('1');
    expect(within(desktopNav).getByLabelText('120 notifications')).toHaveTextContent('99+');
    expect(within(desktopNav).getByLabelText('3 notifications')).toHaveTextContent('3');

    // Mobile hamburger shows indicator dot and total count in aria-label
    expect(screen.getByTestId('mobile-menu-notification-dot')).toBeInTheDocument();
    const openMenuBtn = screen.getByRole('button', { name: 'Open menu (126 notifications)' });
    await user.click(openMenuBtn);

    const drawer = screen.getByRole('dialog');
    const mobileNav = within(drawer).getByRole('navigation', { name: 'Navigation menu' });
    expect(within(mobileNav).getByLabelText('2 notifications')).toHaveTextContent('2');
    expect(within(mobileNav).getByLabelText('1 notification')).toHaveTextContent('1');
    expect(within(mobileNav).getByLabelText('120 notifications')).toHaveTextContent('99+');
    expect(within(mobileNav).getByLabelText('3 notifications')).toHaveTextContent('3');
  });

  it('fetches live notification summary via useNavNotifications when inside QueryClientProvider and skips when user lacks notifiable permissions', async () => {
    const fetchSpy = vi.spyOn(notificationApi, 'fetchNavNotificationSummary').mockResolvedValue({
      investments: 1,
      concursos: 2,
      promotions: 3,
      streaming: 4,
    });

    const permittedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <MemoryRouter>
        <ThemeProvider>
          <QueryClientProvider client={permittedClient}>
            <AppHeader activePage="bills-control" />
          </QueryClientProvider>
        </ThemeProvider>
      </MemoryRouter>,
    );

    const desktopNav = screen.getByRole('navigation', { name: 'Main menu' });
    expect(await within(desktopNav).findByLabelText('1 notification')).toHaveTextContent('1');
    expect(within(desktopNav).getByLabelText('2 notifications')).toHaveTextContent('2');
    expect(within(desktopNav).getByLabelText('3 notifications')).toHaveTextContent('3');
    expect(within(desktopNav).getByLabelText('4 notifications')).toHaveTextContent('4');
    expect(fetchSpy).toHaveBeenCalledOnce();

    unmount();
    permittedClient.clear();
    fetchSpy.mockClear();

    // User with only BILLS_CONTROL & BUDGET should not issue a notification summary fetch
    mocks.admin = {
      id: 'admin-2',
      username: 'amanda',
      permissions: ['BILLS_CONTROL', 'BUDGET'],
    };
    const restrictedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <ThemeProvider>
          <QueryClientProvider client={restrictedClient}>
            <AppHeader activePage="bills-control" />
          </QueryClientProvider>
        </ThemeProvider>
      </MemoryRouter>,
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    restrictedClient.clear();
    fetchSpy.mockRestore();
  });
});
