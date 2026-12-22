import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createBudget,
  createBudgetItem,
  deleteBudget,
  deleteBudgetItem,
  fetchBudget,
  fetchBudgetUsers,
  fetchBudgets,
  updateBudgetItem,
  updateBudgetName,
} from '../services/budget-api-client';
import type { CreateBudgetItemData } from '../types/budget';
import { budgetsKeys } from './query-keys';

export { budgetsKeys };
export const BUDGETS_QUERY_KEY = budgetsKeys.all;

export function useBudgets() {
  return useQuery({ queryKey: budgetsKeys.all, queryFn: fetchBudgets });
}

export function useBudgetUsers(enabled: boolean) {
  return useQuery({ queryKey: budgetsKeys.users, queryFn: fetchBudgetUsers, enabled });
}

export function useBudget(id: string | null) {
  return useQuery({
    queryKey: budgetsKeys.detail(id),
    queryFn: () => fetchBudget(id as string),
    enabled: id !== null,
  });
}

export function useCreateBudget() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => createBudget(name),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: budgetsKeys.all }),
  });
}

export function useUpdateBudgetName() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ budgetId, name }: { budgetId: string; name: string }) =>
      updateBudgetName(budgetId, name),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: budgetsKeys.all }),
  });
}

export function useDeleteBudget() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (budgetId: string) => deleteBudget(budgetId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: budgetsKeys.all }),
  });
}

export function useCreateBudgetItem(budgetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateBudgetItemData) => createBudgetItem(budgetId, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: budgetsKeys.detail(budgetId) }),
  });
}

export function useUpdateBudgetItem(budgetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, data }: { itemId: string; data: CreateBudgetItemData }) =>
      updateBudgetItem(budgetId, itemId, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: budgetsKeys.detail(budgetId) }),
  });
}

export function useDeleteBudgetItem(budgetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (itemId: string) => deleteBudgetItem(budgetId, itemId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: budgetsKeys.detail(budgetId) }),
  });
}
