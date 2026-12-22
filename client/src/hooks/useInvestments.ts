import { useEffect, useMemo, useState } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  archiveInvestment,
  createFixedIncomeInvestment,
  createInvestment,
  createTreasuryInvestment,
  fetchActiveInvestmentQuotes,
  fetchActiveInvestmentRecords,
  fetchArchivedInvestments,
  fetchInvestmentPriceHistory,
  fetchTreasuryProducts,
  updateCorporateEventMonitoring,
  updateCurrentValue,
  updateInvestmentRecommendation,
  updateInvestmentSector,
  updateTargetPrices,
  type CreateFixedIncomeInvestmentPayload,
  type PriceHistoryRange,
} from '../services/investment-api-client';
import type {
  ArchivedInvestmentItem,
  InvestmentListItem,
  InvestmentRecord,
  TreasuryProduct,
} from '../types/investment';
import { corporateEventsKeys, investmentsKeys } from './query-keys';

const QUOTE_RETRY_WINDOW_MS = 15_000;
const QUOTE_RETRY_INTERVAL_MS = 1_500;
const QUOTE_REFRESH_INTERVAL_MS = 1000 * 60 * 5;

export { investmentsKeys };
export const ACTIVE_INVESTMENTS_QUERY_KEY = investmentsKeys.active;
export const ARCHIVED_INVESTMENTS_QUERY_KEY = investmentsKeys.archived;
export const TREASURY_PRODUCTS_QUERY_KEY = investmentsKeys.treasuryProducts;

export type ActiveInvestmentsQueryResult = {
  data: InvestmentListItem[] | undefined;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch: UseQueryResult<InvestmentListItem[], Error>['refetch'];
  pricesLoading: boolean;
};

/**
 * Fetches stored investment data first, then loads live market quotes in a
 * separate query so the UI can show tickers while prices are still loading.
 */
export function useActiveInvestments(): ActiveInvestmentsQueryResult {
  const [quoteRetryWindow, setQuoteRetryWindow] = useState({ tickerKey: '', expired: false });
  const investmentsQuery = useQuery({
    queryKey: investmentsKeys.active,
    queryFn: fetchActiveInvestmentRecords,
    staleTime: 1000 * 60 * 5,
  });

  const stockTickers = useMemo(
    () =>
      investmentsQuery.data
        ?.filter((investment) => investment.type === 'STOCK')
        .map((investment) => investment.ticker)
        .sort() ?? [],
    [investmentsQuery.data],
  );
  const tickerKey = stockTickers.join('|');

  useEffect(() => {
    if (!tickerKey) return;

    setQuoteRetryWindow({ tickerKey, expired: false });
    const timeoutId = setTimeout(() => {
      setQuoteRetryWindow({ tickerKey, expired: true });
    }, QUOTE_RETRY_WINDOW_MS);
    return () => {
      clearTimeout(timeoutId);
    };
  }, [tickerKey]);

  const retryWindowOpen = quoteRetryWindow.tickerKey !== tickerKey || !quoteRetryWindow.expired;
  const quotesQuery = useQuery({
    queryKey: investmentsKeys.quotes(tickerKey),
    queryFn: ({ signal }) => fetchActiveInvestmentQuotes(signal),
    enabled: investmentsQuery.data !== undefined && stockTickers.length > 0,
    staleTime: 0,
    refetchInterval: (query) => {
      const quotes = query.state.data;
      const allQuotesAvailable =
        quotes !== undefined && stockTickers.every((ticker) => quotes[ticker] != null);
      if (!allQuotesAvailable && retryWindowOpen) return QUOTE_RETRY_INTERVAL_MS;
      return QUOTE_REFRESH_INTERVAL_MS;
    },
  });

  const data = useMemo(
    () =>
      investmentsQuery.data?.map((investment) => ({
        ...investment,
        quote:
          investment.type === 'STOCK' ? (quotesQuery.data?.[investment.ticker] ?? null) : null,
      })),
    [investmentsQuery.data, quotesQuery.data],
  );

  const pricesLoading = useMemo(
    () =>
      stockTickers.length > 0 &&
      !stockTickers.every((ticker) => quotesQuery.data?.[ticker] != null) &&
      retryWindowOpen,
    [stockTickers, quotesQuery.data, retryWindowOpen],
  );

  return {
    data,
    isLoading: investmentsQuery.isLoading,
    isError: investmentsQuery.isError,
    error: investmentsQuery.error,
    refetch: investmentsQuery.refetch,
    pricesLoading,
  };
}

export function useArchivedInvestments(): UseQueryResult<ArchivedInvestmentItem[], Error> {
  return useQuery({
    queryKey: investmentsKeys.archived,
    queryFn: fetchArchivedInvestments,
    staleTime: 1000 * 60 * 5,
  });
}

export function useInvestmentPriceHistory(
  investmentId: string,
  range: PriceHistoryRange,
  enabled = true,
) {
  return useQuery({
    queryKey: investmentsKeys.priceHistory(investmentId, range),
    queryFn: () => fetchInvestmentPriceHistory(investmentId, range),
    enabled: Boolean(investmentId) && enabled,
    staleTime: 1000 * 60 * 5,
  });
}

export interface CreateInvestmentInput {
  ticker: string;
  sector: string;
}

export function useCreateInvestment(): UseMutationResult<
  InvestmentRecord,
  Error,
  CreateInvestmentInput
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ticker, sector }: CreateInvestmentInput) => createInvestment(ticker, sector),
    onSuccess: () => qc.invalidateQueries({ queryKey: investmentsKeys.active }),
  });
}

export function useArchiveInvestment(): UseMutationResult<InvestmentRecord, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: archiveInvestment,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: investmentsKeys.active });
      void qc.invalidateQueries({ queryKey: investmentsKeys.archived });
    },
  });
}

export function useUpdateInvestmentSector(): UseMutationResult<
  InvestmentRecord,
  Error,
  { id: string; sector: string }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, sector }: { id: string; sector: string }) =>
      updateInvestmentSector(id, sector),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: investmentsKeys.active });
      void qc.invalidateQueries({ queryKey: investmentsKeys.archived });
    },
  });
}

export interface UpdateTargetPricesInput {
  id: string;
  targetSellPrice?: number | null;
  targetBuyPrice?: number | null;
  targetBuyQuantity?: number | null;
  targetSellQuantity?: number | null;
}

export function useUpdateInvestmentRecommendation(): UseMutationResult<
  InvestmentRecord,
  Error,
  { id: string; recommendation: number | null }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, recommendation }) => updateInvestmentRecommendation(id, recommendation),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: investmentsKeys.active });
      void qc.invalidateQueries({ queryKey: investmentsKeys.archived });
    },
  });
}

export function useUpdateTargetPrices(): UseMutationResult<
  InvestmentRecord,
  Error,
  UpdateTargetPricesInput
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: UpdateTargetPricesInput) => updateTargetPrices(id, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: investmentsKeys.active }),
  });
}

export function useTreasuryProducts(): UseQueryResult<TreasuryProduct[], Error> {
  return useQuery({
    queryKey: investmentsKeys.treasuryProducts,
    queryFn: fetchTreasuryProducts,
    staleTime: 1000 * 60 * 30,
  });
}

export function useCreateTreasuryInvestment(): UseMutationResult<
  InvestmentRecord,
  Error,
  string
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (treasuryProductId: string) => createTreasuryInvestment(treasuryProductId),
    onSuccess: () => qc.invalidateQueries({ queryKey: investmentsKeys.active }),
  });
}

export type CreateFixedIncomeInvestmentInput = CreateFixedIncomeInvestmentPayload;

export function useCreateFixedIncomeInvestment(): UseMutationResult<
  InvestmentRecord,
  Error,
  CreateFixedIncomeInvestmentInput
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateFixedIncomeInvestmentInput) =>
      createFixedIncomeInvestment(payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: investmentsKeys.active }),
  });
}

export interface UpdateCurrentValueInput {
  id: string;
  currentValue: number | null;
}

export function useUpdateCurrentValue(): UseMutationResult<
  InvestmentRecord,
  Error,
  UpdateCurrentValueInput
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, currentValue }: UpdateCurrentValueInput) =>
      updateCurrentValue(id, currentValue),
    onSuccess: () => qc.invalidateQueries({ queryKey: investmentsKeys.active }),
  });
}

export function useUpdateCorporateEventMonitoring(): UseMutationResult<
  InvestmentRecord,
  Error,
  { id: string; monitorCorporateEvents: boolean }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, monitorCorporateEvents }) =>
      updateCorporateEventMonitoring(id, monitorCorporateEvents),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: investmentsKeys.active });
      void qc.invalidateQueries({ queryKey: corporateEventsKeys.all });
    },
  });
}
