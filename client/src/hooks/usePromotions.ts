import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  archivePromotion,
  checkAllPromotions,
  checkPromotion,
  checkPromotionCoupons,
  createPromotion,
  deletePromotion,
  fetchPromotionHistory,
  fetchPromotions,
  markPromotionBought,
  restorePromotion,
  updatePromotion,
} from '../services/promotion-api-client';
import type {
  CheckAllPromotionsResponse,
  CheckPromotionCouponsResponse,
  CheckPromotionResponse,
  CreatePromotionData,
  PromotionPriceCheck,
  PromotionWatch,
  UpdatePromotionData,
} from '../types/promotion';
import { notificationsKeys, promotionsKeys } from './query-keys';

export { promotionsKeys };

export function usePromotions(): UseQueryResult<PromotionWatch[]> {
  return useQuery({
    queryKey: promotionsKeys.all,
    queryFn: fetchPromotions,
  });
}

export function usePromotionHistory(
  watchId: string | null,
): UseQueryResult<PromotionPriceCheck[]> {
  return useQuery({
    queryKey: promotionsKeys.history(watchId),
    queryFn: () => (watchId ? fetchPromotionHistory(watchId) : Promise.resolve([])),
    enabled: Boolean(watchId),
  });
}

export function useCreatePromotion(): UseMutationResult<
  PromotionWatch,
  Error,
  CreatePromotionData
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreatePromotionData) => createPromotion(data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useUpdatePromotion(): UseMutationResult<
  PromotionWatch,
  Error,
  { id: string; data: UpdatePromotionData }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdatePromotionData }) =>
      updatePromotion(id, data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useCheckPromotion(): UseMutationResult<CheckPromotionResponse, Error, string> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => checkPromotion(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useCheckAllPromotions(): UseMutationResult<
  CheckAllPromotionsResponse,
  Error,
  void
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => checkAllPromotions(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useCheckPromotionCoupons(): UseMutationResult<
  CheckPromotionCouponsResponse,
  Error,
  void
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => checkPromotionCoupons(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useMarkPromotionBought(): UseMutationResult<
  PromotionWatch,
  Error,
  { id: string; boughtPrice?: number | null }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, boughtPrice }: { id: string; boughtPrice?: number | null }) =>
      markPromotionBought(id, boughtPrice),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useArchivePromotion(): UseMutationResult<PromotionWatch, Error, string> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => archivePromotion(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useRestorePromotion(): UseMutationResult<PromotionWatch, Error, string> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => restorePromotion(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}

export function useDeletePromotion(): UseMutationResult<undefined, Error, string> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await deletePromotion(id);
      return undefined;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promotionsKeys.all });
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary });
    },
  });
}
