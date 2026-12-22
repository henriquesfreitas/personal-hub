import { request } from './api-client';
import type { PortfolioCommentItem } from '../types/portfolio-comment';

const endpoint = '/api/investments/plan-comments';

export function fetchPortfolioComments(): Promise<PortfolioCommentItem[]> {
  return request<PortfolioCommentItem[]>(endpoint);
}

export function createPortfolioComment(content: string): Promise<PortfolioCommentItem> {
  return request<PortfolioCommentItem>(endpoint, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
}

export function updatePortfolioComment(id: string, content: string): Promise<PortfolioCommentItem> {
  return request<PortfolioCommentItem>(`${endpoint}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify({ content }),
  });
}

export async function deletePortfolioComment(id: string): Promise<void> {
  await request<undefined>(`${endpoint}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
