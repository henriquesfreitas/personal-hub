import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createBill,
  deleteBill,
  editBill,
  fetchBillSettlements,
  fetchBills,
  setBillMonthSettlementPaid,
  updateBillPaid,
} from '../services/bill-api-client';
import type { CreateBillData } from '../types/bill';
import { billsKeys } from './query-keys';

export { billsKeys };
export const BILLS_QUERY_KEY = billsKeys.all;
export const BILL_SETTLEMENTS_QUERY_KEY = billsKeys.settlements;

export function useBills() {
  return useQuery({ queryKey: billsKeys.all, queryFn: fetchBills });
}

export function useBillSettlements() {
  return useQuery({ queryKey: billsKeys.settlements, queryFn: fetchBillSettlements });
}

export function useSetBillMonthSettlementPaid() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ month, settlementPaid }: { month: string; settlementPaid: boolean }) =>
      setBillMonthSettlementPaid(month, settlementPaid),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: billsKeys.settlements }),
  });
}

export function useCreateBill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateBillData) => createBill(data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: billsKeys.all }),
  });
}

export function useEditBill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: CreateBillData }) => editBill(id, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: billsKeys.all }),
  });
}

export function useDeleteBill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteBill(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: billsKeys.all }),
  });
}

export function useUpdateBillPaid() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isPaid }: { id: string; isPaid: boolean }) => updateBillPaid(id, isPaid),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: billsKeys.all }),
  });
}
