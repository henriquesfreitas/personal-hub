import type { ListConcursosFilters } from '@/types/concurso';
import type { CorporateEventStatus } from '@/types/corporate-event';
import type { NewsFeedSourceId } from '@/services/news-api-client';
import type { ListStreamingTitlesFilters } from '@/types/streaming';

export const investmentsKeys = {
  all: ['investments'] as const,
  active: ['investments', 'active'] as const,
  archived: ['investments', 'archived'] as const,
  quotes: (tickerKey: string) => ['investments', 'quotes', tickerKey] as const,
  priceHistory: (investmentId: string, range: string) =>
    ['investments', investmentId, 'price-history', range] as const,
  treasuryProducts: ['treasury-products'] as const,
};

export const ordersKeys = {
  all: ['orders'] as const,
  listAll: ['orders', 'all'] as const,
  byInvestment: (investmentId: string) => ['orders', investmentId] as const,
};

export const commentsKeys = {
  all: ['comments'] as const,
  latestDates: ['comments', 'latest-dates'] as const,
  byInvestment: (investmentId: string) => ['comments', investmentId] as const,
};

export const portfolioCommentsKeys = {
  all: ['portfolio-comments'] as const,
};

export const billsKeys = {
  all: ['bills'] as const,
  settlements: ['bills', 'settlements'] as const,
};

export const budgetsKeys = {
  all: ['budgets'] as const,
  users: ['budgets', 'users'] as const,
  detail: (id: string | null) => ['budgets', id] as const,
};

export const newsKeys = {
  all: ['news'] as const,
  feed: (source: NewsFeedSourceId) => ['news', 'feed', source] as const,
};

export const promotionsKeys = {
  all: ['promotions'] as const,
  history: (watchId: string | null) => ['promotions', 'history', watchId] as const,
};

export const corporateEventsKeys = {
  all: ['corporate-events'] as const,
  list: (params: {
    status?: 'ALL' | CorporateEventStatus;
    investmentId?: string;
    limit?: number;
  }) => ['corporate-events', 'list', params] as const,
  runs: ['corporate-events', 'runs'] as const,
};

export const concursosKeys = {
  all: ['concursos'] as const,
  list: (filters: ListConcursosFilters) => ['concursos', 'list', filters] as const,
  runs: ['concursos', 'runs'] as const,
};

export const streamingKeys = {
  all: ['streaming'] as const,
  titles: (filters: ListStreamingTitlesFilters) => ['streaming', 'titles', filters] as const,
  infiniteTitles: (filters: Omit<ListStreamingTitlesFilters, 'page'>) =>
    ['streaming', 'titles-infinite', filters] as const,
  config: ['streaming', 'config'] as const,
  runs: ['streaming', 'runs'] as const,
};

export const notificationsKeys = {
  all: ['notifications'] as const,
  summary: ['notifications', 'summary'] as const,
};
