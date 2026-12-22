import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  createOrder,
  deleteOrder,
  fetchAllOrders,
  fetchOrders,
  updateOrder,
  type ComputedPosition,
} from '../services/order-api-client';
import type {
  AddOrderFormData,
  OrderListItem,
  OrderWithTicker,
  UpdateOrderFormData,
} from '../types/order';
import { investmentsKeys, ordersKeys } from './query-keys';

export { ordersKeys };

export function useOrders(
  investmentId: string,
  enabled = true,
): UseQueryResult<OrderListItem[], Error> {
  return useQuery({
    queryKey: ordersKeys.byInvestment(investmentId),
    queryFn: () => fetchOrders(investmentId),
    staleTime: 0,
    enabled: Boolean(investmentId) && enabled,
  });
}

export function useAllOrders(): UseQueryResult<OrderWithTicker[], Error> {
  return useQuery({
    queryKey: ordersKeys.listAll,
    queryFn: fetchAllOrders,
  });
}

export function useCreateOrder(
  investmentId: string,
): UseMutationResult<ComputedPosition, Error, AddOrderFormData> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: AddOrderFormData) => createOrder(investmentId, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ordersKeys.byInvestment(investmentId) });
      void qc.invalidateQueries({ queryKey: ordersKeys.listAll });
      void qc.invalidateQueries({ queryKey: investmentsKeys.active });
    },
  });
}

export function useUpdateOrder(
  investmentId: string,
): UseMutationResult<ComputedPosition, Error, { orderId: string; data: UpdateOrderFormData }> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, data }: { orderId: string; data: UpdateOrderFormData }) =>
      updateOrder(investmentId, orderId, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ordersKeys.byInvestment(investmentId) });
      void qc.invalidateQueries({ queryKey: ordersKeys.listAll });
      void qc.invalidateQueries({ queryKey: investmentsKeys.active });
    },
  });
}

export function useDeleteOrder(
  investmentId: string,
): UseMutationResult<ComputedPosition, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string) => deleteOrder(investmentId, orderId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ordersKeys.byInvestment(investmentId) });
      void qc.invalidateQueries({ queryKey: ordersKeys.listAll });
      void qc.invalidateQueries({ queryKey: investmentsKeys.active });
    },
  });
}
