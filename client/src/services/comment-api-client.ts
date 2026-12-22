import { request } from './api-client';
import type { CommentItem } from '../types/comment';

/** Fetches the latest comment/update timestamp for each investment in one request. */
export function fetchLatestCommentDates(): Promise<Record<string, string>> {
  return request<Record<string, string>>('/api/investments/comment-dates');
}

/**
 * Fetches all comments for an investment, newest first.
 * GET /api/investments/:id/comments
 */
export function fetchComments(investmentId: string): Promise<CommentItem[]> {
  return request<CommentItem[]>(
    `/api/investments/${encodeURIComponent(investmentId)}/comments`,
  );
}

/**
 * Creates a new comment for an investment.
 * POST /api/investments/:id/comments
 */
export function createComment(investmentId: string, content: string): Promise<CommentItem> {
  return request<CommentItem>(
    `/api/investments/${encodeURIComponent(investmentId)}/comments`,
    {
      method: 'POST',
      body: JSON.stringify({ content }),
    },
  );
}

/**
 * Updates the content of an existing comment.
 * PUT /api/investments/:id/comments/:commentId
 */
export function updateComment(
  investmentId: string,
  commentId: string,
  content: string,
): Promise<CommentItem> {
  return request<CommentItem>(
    `/api/investments/${encodeURIComponent(investmentId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ content }),
    },
  );
}

/**
 * Deletes a comment.
 * DELETE /api/investments/:id/comments/:commentId
 */
export async function deleteComment(investmentId: string, commentId: string): Promise<void> {
  await request<undefined>(
    `/api/investments/${encodeURIComponent(investmentId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'DELETE',
    },
  );
}
