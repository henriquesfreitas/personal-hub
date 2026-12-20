import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchNewsFeed } from '../services/news-api-client';

const PAYLOAD = {
  source: 'infomoney' as const,
  feedPath: '/news/feed',
  title: 'Finance Manager News',
  lastBuildDate: 'Thu, 12 Nov 2026 01:00:52 +0000',
  filter: ['Esportes', 'Loterias', 'Consumo', 'Comsumo', 'Day Trade'],
  included: [
    {
      id: '1',
      title: 'Market outlook',
      link: 'https://example.com/market',
      publishedAt: null,
      categories: ['Mercados'],
      summary: 'Markets rose.',
    },
  ],
  excluded: [
    {
      id: '2',
      title: 'Lottery result',
      link: 'https://example.com/lottery',
      publishedAt: null,
      categories: ['Loterias'],
      summary: 'Numbers.',
      matchedCategories: ['Loterias'],
    },
  ],
  xml: '<rss><channel><title>Finance Manager News</title></channel></rss>',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchNewsFeed', () => {
  it('requests the InfoMoney classification endpoint with credentials by default', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(PAYLOAD), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchNewsFeed()).resolves.toEqual(PAYLOAD);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/news$/);
    expect(init.credentials).toBe('include');
  });

  it('requests /api/news?source=tecnoblog when tecnoblog source is selected', async () => {
    const tecnoblogPayload = {
      ...PAYLOAD,
      source: 'tecnoblog' as const,
      feedPath: '/news/feed/tecnoblog',
      title: 'Finance Manager — Tecnoblog',
      filter: ['/achados/', '/publieditoriais/'],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(tecnoblogPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchNewsFeed('tecnoblog')).resolves.toEqual(tecnoblogPayload);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/news\?source=tecnoblog$/);
    expect(init.credentials).toBe('include');
  });

  it('requests /api/news?source=tudocelular when tudocelular source is selected', async () => {
    const tcPayload = {
      ...PAYLOAD,
      source: 'tudocelular' as const,
      feedPath: '/news/feed/tudocelular',
      title: 'Finance Manager — TudoCelular',
      filter: ['Promoções', 'Pacote de segurança'],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(tcPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchNewsFeed('tudocelular')).resolves.toEqual(tcPayload);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/news\?source=tudocelular$/);
    expect(init.credentials).toBe('include');
  });

  it('uses the server error message when the feed cannot be loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'Unable to load the news feed' }), {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(fetchNewsFeed()).rejects.toThrow('Unable to load the news feed');
  });
});
