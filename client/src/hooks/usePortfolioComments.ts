import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createPortfolioComment,
  deletePortfolioComment,
  fetchPortfolioComments,
  updatePortfolioComment,
} from '@/services/portfolio-comment-api-client';
import { portfolioCommentsKeys } from './query-keys';

export { portfolioCommentsKeys };

export function usePortfolioComments(enabled = true) {
  return useQuery({
    queryKey: portfolioCommentsKeys.all,
    queryFn: fetchPortfolioComments,
    staleTime: 0,
    enabled,
  });
}

export function useCreatePortfolioComment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createPortfolioComment,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: portfolioCommentsKeys.all }),
  });
}

export function useUpdatePortfolioComment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, content }: { id: string; content: string }) =>
      updatePortfolioComment(id, content),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: portfolioCommentsKeys.all }),
  });
}

export function useDeletePortfolioComment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deletePortfolioComment,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: portfolioCommentsKeys.all }),
  });
}
