import { describe, expect, it, vi } from 'vitest';
import {
  assertSafeImdbWatchlistUrl,
  fetchImdbWatchlist,
  ImdbCsvValidationError,
  parseImdbWatchlistCsv,
  validateImdbWatchlistUrl,
} from '../services/streaming/imdb-watchlist-service.js';

const publicDns = vi.fn(async () => [{ address: '18.155.10.20', family: 4 }]);
const privateDns = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]);

describe('imdb-watchlist-service', () => {
  it('enforces strict HTTPS + imdb.com hostname and rejects private IPs', async () => {
    expect(
      validateImdbWatchlistUrl(
        'https://www.imdb.com/pt/user/ur0000000/watchlist/',
      ).hostname,
    ).toBe('www.imdb.com');
    expect(validateImdbWatchlistUrl('https://imdb.com/user/ur123/watchlist/').hostname).toBe(
      'imdb.com',
    );

    expect(() => validateImdbWatchlistUrl('http://www.imdb.com/user/ur123/watchlist/')).toThrow(
      /HTTPS/i,
    );
    expect(() => validateImdbWatchlistUrl('https://evil.imdb.com.attacker.com/')).toThrow(
      /imdb\.com/i,
    );
    expect(() => validateImdbWatchlistUrl('https://user:pass@www.imdb.com/watchlist/')).toThrow(
      /credentials/i,
    );
    expect(() => validateImdbWatchlistUrl('https://169.254.169.254/latest/meta-data')).toThrow(
      /imdb\.com/i,
    );

    await expect(
      assertSafeImdbWatchlistUrl('https://www.imdb.com/watchlist/', privateDns),
    ).rejects.toThrow(/private IP/i);
    await expect(
      assertSafeImdbWatchlistUrl('https://www.imdb.com/watchlist/', publicDns),
    ).resolves.toBeInstanceOf(URL);
  });

  it('reports BLOCKED cleanly on AWS WAF / HTTP 202 / 403 / 429 without bypassing', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('<html><script>window.gokuProps = {}</script></html>', {
        status: 202,
        headers: { 'x-amzn-waf-action': 'challenge' },
      }),
    );

    const result = await fetchImdbWatchlist('https://www.imdb.com/pt/user/ur123/watchlist/', {
      fetchImpl: fetchMock,
      dnsLookupImpl: publicDns,
    });

    expect(result.sourceLog.status).toBe('BLOCKED');
    expect(result.sourceLog.httpStatus).toBe(202);
    expect(result.items).toEqual([]);
    expect(result.sourceLog.errorMessage).toContain('CSV Export');
  });

  it('parses __NEXT_DATA__ watchlist payload and flags truncation warning', async () => {
    const nextData = {
      props: {
        pageProps: {
          mainColumnData: {
            predefinedList: {
              titleListItemSearch: {
                total: 2,
                edges: [
                  {
                    node: {
                      absolutePosition: 1,
                      created: '2026-01-10T00:00:00Z',
                      listItem: {
                        id: 'tt0903747',
                        titleText: { text: 'Breaking Bad' },
                        originalTitleText: { text: 'Breaking Bad' },
                        titleType: { id: 'tvSeries', isSeries: true },
                        releaseYear: { year: 2008 },
                        ratingsSummary: { aggregateRating: 9.5, voteCount: 2200000 },
                        runtime: { seconds: 2940 },
                        titleGenres: { genres: [{ genre: { text: 'Crime' } }] },
                        primaryImage: { url: 'https://m.media-amazon.com/images/M/bb.jpg' },
                        plot: { plotText: { plainText: 'A chemistry teacher turns to crime.' } },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    };
    const html = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></body></html>`;

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );

    const result = await fetchImdbWatchlist('https://www.imdb.com/pt/user/ur123/watchlist/', {
      fetchImpl: fetchMock,
      dnsLookupImpl: publicDns,
    });

    expect(result.sourceLog.status).toBe('WARNING');
    expect(result.totalReportedCount).toBe(2);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      imdbId: 'tt0903747',
      title: 'Breaking Bad',
      mediaType: 'SERIES',
      releaseYear: 2008,
      imdbRating: 9.5,
      imdbVotes: 2200000,
      runtimeMinutes: 49,
      posterUrl: 'https://m.media-amazon.com/images/M/bb.jpg',
      watchlistPosition: 1,
    });
  });

  it('falls back to JSON-LD ItemList when __NEXT_DATA__ is absent', async () => {
    const jsonLd = {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      numberOfItems: 1,
      itemListElement: [
        {
          position: 1,
          item: {
            '@type': 'Movie',
            url: 'https://www.imdb.com/title/tt0111161/',
            name: 'The Shawshank Redemption',
            image: 'https://m.media-amazon.com/images/M/sr.jpg',
            aggregateRating: { ratingValue: '9.3', ratingCount: '2900000' },
          },
        },
      ],
    };
    const html = `<html><head><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head></html>`;

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );

    const result = await fetchImdbWatchlist('https://www.imdb.com/pt/user/ur123/watchlist/', {
      fetchImpl: fetchMock,
      dnsLookupImpl: publicDns,
    });

    expect(result.sourceLog.status).toBe('OK');
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      imdbId: 'tt0111161',
      title: 'The Shawshank Redemption',
      mediaType: 'MOVIE',
      imdbRating: 9.3,
    });
  });

  it('parses RFC-4180 IMDb CSV exports with quoted commas, BOM, dedupe, and rejects invalid CSV', () => {
    const csv = [
      '\uFEFFPosition,Const,Created,Modified,Description,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date',
      '1,tt0903747,2026-01-01,2026-01-01,"Note with, comma",Breaking Bad,"Breaking Bad",https://www.imdb.com/title/tt0903747/,tvSeries,9.5,49,2008,"Crime, Drama, Thriller",2200000,2008-01-20',
      '2,tt0133093,2026-01-02,2026-01-02,,"Matrix, The","The Matrix",https://www.imdb.com/title/tt0133093/,movie,8.7,136,1999,"Action, Sci-Fi",2000000,1999-03-31',
      '3,tt0903747,2026-01-03,2026-01-03,,Duplicate BB,Breaking Bad,https://www.imdb.com/title/tt0903747/,tvSeries,9.5,49,2008,Crime,2200000,2008-01-20',
      '4,INVALID,,2026-01-03,,Bad Row,Bad Row,,movie,7.0,90,2020,Drama,1000,',
    ].join('\r\n');

    const items = parseImdbWatchlistCsv(csv);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      imdbId: 'tt0903747',
      title: 'Breaking Bad',
      mediaType: 'SERIES',
      imdbRating: 9.5,
      genres: ['Crime', 'Drama', 'Thriller'],
      synopsis: 'Note with, comma',
    });
    expect(items[1]).toMatchObject({
      imdbId: 'tt0133093',
      title: 'Matrix, The',
      originalTitle: 'The Matrix',
      mediaType: 'MOVIE',
      runtimeMinutes: 136,
    });

    expect(() => parseImdbWatchlistCsv('')).toThrow(ImdbCsvValidationError);
    expect(() => parseImdbWatchlistCsv('Foo,Bar\n1,2')).toThrow(ImdbCsvValidationError);
    expect(() => parseImdbWatchlistCsv('Const,Title\nBADID,No Match')).toThrow(ImdbCsvValidationError);
  });
});
