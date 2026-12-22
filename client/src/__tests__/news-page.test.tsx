import React from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NewsPage } from '../pages/NewsPage';
import { LanguageProvider } from '../contexts/language-context';
import { ThemeProvider } from '../contexts/theme-context';
import type { NewsFeedSourceId } from '../services/news-api-client';

const mocks = vi.hoisted(() => ({
  useNewsFeed: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('../hooks/useNews', () => ({
  useNewsFeed: mocks.useNewsFeed,
}));

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    admin: {
      id: 'admin-1',
      username: 'admin_finance',
      permissions: ['INVESTMENTS', 'BILLS_CONTROL', 'BUDGET', 'CONCURSOS', 'PROMOTIONS', 'ADMIN'],
    },
    logout: mocks.logout,
  }),
}));

const INFOMONEY_DATA = {
  source: 'infomoney' as const,
  feedPath: '/news/feed',
  title: 'Finance Manager News',
  lastBuildDate: 'Thu, 12 Nov 2026 01:00:52 +0000',
  filter: ['Esportes', 'Loterias', 'Consumo', 'Comsumo', 'Day Trade'],
  included: [
    {
      id: '1',
      title: 'Market outlook',
      link: 'https://example.com/market',
      publishedAt: null,
      categories: ['Mercados'],
      summary: 'Markets rose.',
    },
  ],
  excluded: [
    {
      id: '2',
      title: 'Lottery result',
      link: 'https://example.com/lottery',
      publishedAt: null,
      categories: ['Loterias'],
      summary: 'Numbers.',
      matchedCategories: ['Loterias'],
    },
  ],
  xml: '<rss><channel><title>Finance Manager News</title></channel></rss>',
};

const TECNOBLOG_DATA = {
  source: 'tecnoblog' as const,
  feedPath: '/news/feed/tecnoblog',
  title: 'Finance Manager — Tecnoblog',
  lastBuildDate: 'Fri, 18 Dec 2026 21:47:58 +0000',
  filter: ['/achados/', '/publieditoriais/'],
  included: [
    {
      id: 'tb-1',
      title: 'Sony não tem pressa para PS6',
      link: 'https://tecnoblog.net/noticias/sony-ps6/',
      publishedAt: null,
      categories: ['Jogos'],
      summary: 'PS5 segue forte.',
    },
  ],
  excluded: [
    {
      id: 'tb-2',
      title: 'Galaxy Z Fold 8 atinge menor preço',
      link: 'https://tecnoblog.net/achados/galaxy-z-fold-8/',
      publishedAt: null,
      categories: ['Celulares'],
      summary: 'Oferta de Natal.',
      matchedCategories: ['/achados/'],
    },
  ],
  xml: '<rss><channel><title>Finance Manager — Tecnoblog</title></channel></rss>',
};

const TUDOCELULAR_DATA = {
  source: 'tudocelular' as const,
  feedPath: '/news/feed/tudocelular',
  title: 'Finance Manager — TudoCelular',
  lastBuildDate: 'Sun, 20 Dec 2026 13:40:21 +0200',
  filter: ['Promoções', 'Pacote de segurança'],
  included: [
    {
      id: 'tc-1',
      title: 'iPad mini 8: desmonte revela tela OLED',
      link: 'https://www.tudocelular.com/curiosidade/noticias/n270014/ipad-mini-8.html',
      publishedAt: null,
      categories: ['Curiosidade'],
      summary: 'Desmontagem da iFixit.',
    },
  ],
  excluded: [
    {
      id: 'tc-2',
      title: 'Galaxy A57 recebe 97 correções de segurança no último patch de 2026',
      link: 'https://www.tudocelular.com/software/noticias/n269904/galaxy-a57-patch.html',
      publishedAt: null,
      categories: ['Software'],
      summary: 'Patch de dezembro.',
      matchedCategories: ['Pacote de segurança'],
    },
  ],
  xml: '<rss><channel><title>Finance Manager — TudoCelular</title></channel></rss>',
};

function renderPage(): void {
  const initialEntry = `${window.location.pathname}${window.location.search}`;
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ThemeProvider>
        <LanguageProvider>
          <NewsPage />
        </LanguageProvider>
      </ThemeProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/news');
  window.localStorage.setItem('finance-manager:news-language', 'en');
  mocks.useNewsFeed.mockImplementation((source: NewsFeedSourceId = 'infomoney') => ({
    data:
      source === 'tecnoblog'
        ? TECNOBLOG_DATA
        : source === 'tudocelular'
          ? TUDOCELULAR_DATA
          : INFOMONEY_DATA,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('NewsPage', () => {
  it('renders AppHeader with News active, the active filter, and included InfoMoney stories', () => {
    renderPage();

    expect(screen.getByRole('navigation', { name: 'Main menu' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Active filter' })).toBeInTheDocument();
    expect(screen.getByText('Day Trade')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Included\s*\(1\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Excluded\s*\(1\)/ })).toBeInTheDocument();
    expect(screen.getByText('Market outlook')).toBeInTheDocument();
    expect(screen.getByText(/\/news\/feed$/)).toBeInTheDocument();
  });

  it('shows excluded stories and the category that removed them', async () => {
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: /Excluded\s*\(1\)/ }));

    expect(screen.getByText('Lottery result')).toBeInTheDocument();
    expect(screen.getByText(/Excluded by: Loterias/)).toBeInTheDocument();
  });

  it('switches to the Tecnoblog RSS feed and shows its promo filter and RSS URL', async () => {
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: 'Tecnoblog' }));

    expect(mocks.useNewsFeed).toHaveBeenCalledWith('tecnoblog');
    expect(screen.getByText('Sony não tem pressa para PS6')).toBeInTheDocument();
    expect(screen.getByText('/achados/')).toBeInTheDocument();
    expect(screen.getByText('/publieditoriais/')).toBeInTheDocument();
    expect(screen.getByText(/\/news\/feed\/tecnoblog$/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Excluded\s*\(1\)/ }));
    expect(screen.getByText('Galaxy Z Fold 8 atinge menor preço')).toBeInTheDocument();
    expect(screen.getByText(/Excluded by: \/achados\//)).toBeInTheDocument();
  });

  it('switches to the TudoCelular RSS feed and shows its promo and security-patch filters', async () => {
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: 'TudoCelular' }));

    expect(mocks.useNewsFeed).toHaveBeenCalledWith('tudocelular');
    expect(screen.getByText('iPad mini 8: desmonte revela tela OLED')).toBeInTheDocument();
    expect(screen.getByText('Promoções')).toBeInTheDocument();
    expect(screen.getByText('Pacote de segurança')).toBeInTheDocument();
    expect(screen.getByText(/\/news\/feed\/tudocelular$/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Excluded\s*\(1\)/ }));
    expect(
      screen.getByText('Galaxy A57 recebe 97 correções de segurança no último patch de 2026'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Excluded by: Pacote de segurança/)).toBeInTheDocument();
  });

  it('shows the filtered XML in the XML tab', async () => {
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: 'XML feed' }));

    expect(document.querySelector('pre')?.textContent).toContain('<rss>');
  });
});
