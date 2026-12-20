/**
 * Admin news feed client.
 *
 * The server reads the selected upstream RSS feed (InfoMoney, Tecnoblog, or
 * TudoCelular) and returns both sides of the filter: stories that stay in the
 * RSS document and stories that are removed, including the category, URL, or
 * keyword rule that caused each exclusion.
 */

import { BASE_URL } from './api-client';

export type NewsFeedSourceId = 'infomoney' | 'tecnoblog' | 'tudocelular';

export interface NewsFeedItem {
  id: string;
  title: string;
  link: string;
  publishedAt: string | null;
  categories: string[];
  summary: string;
}

export interface ExcludedNewsFeedItem extends NewsFeedItem {
  /** Feed categories or URL path rules that matched the active filter. */
  matchedCategories: string[];
}

export interface NewsFeedResponse {
  source?: NewsFeedSourceId;
  feedPath?: string;
  title: string;
  lastBuildDate: string | null;
  filter: string[];
  included: NewsFeedItem[];
  excluded: ExcludedNewsFeedItem[];
  /** The filtered RSS document served by /news/feed (or /news/feed/:source). */
  xml: string;
}

export async function fetchNewsFeed(
  source: NewsFeedSourceId = 'infomoney',
  signal?: AbortSignal,
): Promise<NewsFeedResponse> {
  const path = source === 'infomoney' ? '/api/news' : `/api/news?source=${encodeURIComponent(source)}`;
  const res = await fetch(`${BASE_URL}${path}`, {
    credentials: 'include',
    ...(signal ? { signal } : {}),
  });

  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    const message =
      typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
        ? body.error
        : `HTTP ${String(res.status)}`;
    throw new Error(message);
  }

  const body: unknown = await res.json();
  return body as NewsFeedResponse;
}
