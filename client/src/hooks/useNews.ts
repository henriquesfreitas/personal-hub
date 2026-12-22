import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  fetchNewsFeed,
  type NewsFeedResponse,
  type NewsFeedSourceId,
} from '../services/news-api-client';
import { newsKeys } from './query-keys';

export { newsKeys };
export const NEWS_FEED_QUERY_KEY = ['news', 'feed'] as const;

export function useNewsFeed(
  source: NewsFeedSourceId = 'infomoney',
): UseQueryResult<NewsFeedResponse> {
  return useQuery({
    queryKey: newsKeys.feed(source),
    queryFn: ({ signal }) => fetchNewsFeed(source, signal),
    staleTime: 0,
    refetchOnMount: 'always',
  });
}
