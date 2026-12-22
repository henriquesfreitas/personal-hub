import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  createComment,
  deleteComment,
  fetchComments,
  fetchLatestCommentDates,
  updateComment,
} from '../services/comment-api-client';
import type { CommentItem } from '../types/comment';
import { commentsKeys } from './query-keys';

export { commentsKeys };

/** Shares one request across every row that displays its latest comment date. */
export function useLatestCommentDates(): UseQueryResult<Record<string, string>> {
  return useQuery({
    queryKey: commentsKeys.latestDates,
    queryFn: fetchLatestCommentDates,
    staleTime: 60_000,
  });
}

/**
 * Fetches all comments for an investment, newest first.
 * staleTime: 0 ensures always-fresh data when the modal opens.
 */
export function useComments(investmentId: string): UseQueryResult<CommentItem[]> {
  return useQuery({
    queryKey: commentsKeys.byInvestment(investmentId),
    queryFn: () => fetchComments(investmentId),
    staleTime: 0,
    enabled: Boolean(investmentId),
  });
}

export function useCreateComment(
  investmentId: string,
): UseMutationResult<CommentItem, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (content: string) => createComment(investmentId, content),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: commentsKeys.byInvestment(investmentId) });
      void qc.invalidateQueries({ queryKey: commentsKeys.latestDates });
    },
  });
}

export function useUpdateComment(
  investmentId: string,
): UseMutationResult<CommentItem, Error, { commentId: string; content: string }> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId, content }: { commentId: string; content: string }) =>
      updateComment(investmentId, commentId, content),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: commentsKeys.byInvestment(investmentId) });
      void qc.invalidateQueries({ queryKey: commentsKeys.latestDates });
    },
  });
}

export function useDeleteComment(
  investmentId: string,
): UseMutationResult<void, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) => deleteComment(investmentId, commentId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: commentsKeys.byInvestment(investmentId) });
      void qc.invalidateQueries({ queryKey: commentsKeys.latestDates });
    },
  });
}
