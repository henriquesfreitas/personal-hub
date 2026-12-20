import { describe, expect, it, vi } from 'vitest';
import {
  fetchJustWatchCatalogSlice,
  lookupWatchlistAvailability,
  resolveBrazilFlatratePackages,
  sanitizePosterUrl,
} from '../services/streaming/justwatch-client.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('justwatch-client', () => {
  it('sanitizes poster URLs strictly to HTTPS JustWatch and IMDb CDNs', () => {
    expect(sanitizePosterUrl('/poster/12345/{profile}/breaking-bad.{format}')).toBe(
      'https://images.justwatch.com/poster/12345/s332/breaking-bad.jpg',
    );
    expect(sanitizePosterUrl('https://m.media-amazon.com/images/M/MV5B.jpg')).toBe(
      'https://m.media-amazon.com/images/M/MV5B.jpg',
    );
    expect(sanitizePosterUrl('http://images.justwatch.com/poster/1/s332/a.jpg')).toBeNull();
    expect(sanitizePosterUrl('https://evil.example.com/poster.jpg')).toBeNull();
    expect(sanitizePosterUrl('https://user:pass@images.justwatch.com/poster/1/s332/a.jpg')).toBeNull();
    expect(sanitizePosterUrl('/relative/other.jpg')).toBeNull();
    expect(sanitizePosterUrl(null)).toBeNull();
  });

  it('dynamically resolves standard BR flatrate packages and excludes add-on channels', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        data: {
          packages: [
            { packageId: 1899, shortName: 'mxx', technicalName: 'max', clearName: 'Max' },
            {
              packageId: 2000,
              shortName: 'amz_max',
              technicalName: 'maxamazonchannel',
              clearName: 'Max Amazon Channel',
            },
            { packageId: 307, shortName: 'glb', technicalName: 'globoplay', clearName: 'Globoplay' },
            {
              packageId: 901,
              shortName: 'tcn',
              technicalName: 'telecine',
              clearName: 'Telecine',
            },
            {
              packageId: 902,
              shortName: 'glc',
              technicalName: 'globoplaycanais',
              clearName: 'Globoplay + Canais',
            },
            {
              packageId: 903,
              shortName: 'prm',
              technicalName: 'premiere',
              clearName: 'Premiere',
            },
          ],
        },
      }),
    );

    const result = await resolveBrazilFlatratePackages(fetchMock);
    expect(result.HBO_MAX).toEqual(['mxx']);
    expect(result.GLOBOPLAY).toEqual(['glb']);
    expect(result.warningMessage).toBeNull();
  });

  it('falls back to default short names with a warning when package lookup fails', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('network down'));

    const result = await resolveBrazilFlatratePackages(fetchMock);
    expect(result.HBO_MAX).toEqual(['mxx', 'hbm', 'hbo']);
    expect(result.GLOBOPLAY).toEqual(['glb']);
    expect(result.warningMessage).toContain('network down');
  });

  it('paginates popularTitles and defensively enforces IMDb >= minRating and FLATRATE only', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            popularTitles: {
              pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
              edges: [
                {
                  node: {
                    id: 'tm100',
                    content: {
                      title: 'Cidade de Deus',
                      originalTitle: 'City of God',
                      originalReleaseYear: 2002,
                      shortDescription: 'Clássico brasileiro.',
                      runtime: 130,
                      fullPath: '/br/filme/cidade-de-deus',
                      posterUrl: '/poster/999/{profile}/cidade.{format}',
                      genres: [{ translation: 'Drama' }, { translation: 'Crime' }],
                      externalIds: { imdbId: 'tt0317248' },
                      scoring: { imdbScore: 8.6, imdbVotes: 800000 },
                    },
                    offers: [
                      {
                        monetizationType: 'FLATRATE',
                        standardWebURL: 'https://play.max.com/movie/123',
                        package: { shortName: 'mxx', technicalName: 'max', clearName: 'Max' },
                      },
                    ],
                  },
                },
                {
                  // Below rating threshold — must be filtered out locally
                  node: {
                    id: 'tm200',
                    content: {
                      title: 'Low Rated Film',
                      externalIds: { imdbId: 'tt1111111' },
                      scoring: { imdbScore: 6.8, imdbVotes: 5000 },
                    },
                    offers: [
                      {
                        monetizationType: 'FLATRATE',
                        standardWebURL: 'https://play.max.com/movie/200',
                        package: { shortName: 'mxx', technicalName: 'max', clearName: 'Max' },
                      },
                    ],
                  },
                },
              ],
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            popularTitles: {
              pageInfo: { hasNextPage: false, endCursor: null },
              edges: [
                {
                  // RENT offer only — must be rejected
                  node: {
                    id: 'tm300',
                    content: {
                      title: 'Rent Only Film',
                      externalIds: { imdbId: 'tt2222222' },
                      scoring: { imdbScore: 8.0, imdbVotes: 10000 },
                    },
                    offers: [
                      {
                        monetizationType: 'RENT',
                        standardWebURL: 'https://play.max.com/rent/300',
                        package: { shortName: 'mxx', technicalName: 'max', clearName: 'Max' },
                      },
                    ],
                  },
                },
                {
                  // Add-on channel only — must be rejected
                  node: {
                    id: 'tm400',
                    content: {
                      title: 'Addon Channel Film',
                      externalIds: { imdbId: 'tt3333333' },
                      scoring: { imdbScore: 8.1, imdbVotes: 12000 },
                    },
                    offers: [
                      {
                        monetizationType: 'FLATRATE',
                        standardWebURL: 'https://amazon.com.br/video/400',
                        package: {
                          shortName: 'amz_max',
                          technicalName: 'maxamazonchannel',
                          clearName: 'Max Amazon Channel',
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        }),
      );

    const result = await fetchJustWatchCatalogSlice('HBO_MAX', 'MOVIE', ['mxx'], {
      fetchImpl: fetchMock,
      pageDelayMs: 0,
      minImdbRating: 7.0,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.sourceLog.status).toBe('OK');
    expect(result.sourceLog.itemsFetched).toBe(4);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      imdbId: 'tt0317248',
      justwatchId: 'tm100',
      title: 'Cidade de Deus',
      platform: 'HBO_MAX',
      imdbRating: 8.6,
      posterUrl: 'https://images.justwatch.com/poster/999/s332/cidade.jpg',
      platformUrl: 'https://play.max.com/movie/123',
    });
  });

  it('matches watchlist availability strictly by externalIds.imdbId', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        data: {
          popularTitles: {
            edges: [
              {
                node: {
                  id: 'ts99',
                  content: {
                    title: 'Other Show',
                    externalIds: { imdbId: 'tt9999999' },
                    scoring: { imdbScore: 6.5, imdbVotes: 200 },
                  },
                  offers: [
                    {
                      monetizationType: 'FLATRATE',
                      standardWebURL: 'https://globoplay.globo.com/other',
                      package: { shortName: 'glb', technicalName: 'globoplay', clearName: 'Globoplay' },
                    },
                  ],
                },
              },
              {
                node: {
                  id: 'ts55',
                  content: {
                    title: 'Exact Match Show',
                    fullPath: '/br/serie/exact',
                    posterUrl: '/poster/55/{profile}/exact.{format}',
                    externalIds: { imdbId: 'tt0555555' },
                    scoring: { imdbScore: 6.8, imdbVotes: 3500 },
                  },
                  offers: [
                    {
                      monetizationType: 'FLATRATE',
                      standardWebURL: 'https://globoplay.globo.com/exact',
                      package: { shortName: 'glb', technicalName: 'globoplay', clearName: 'Globoplay' },
                    },
                  ],
                },
              },
            ],
          },
        },
      }),
    );

    const lookup = await lookupWatchlistAvailability(
      [{ imdbId: 'tt0555555', title: 'Exact Match Show' }],
      { HBO_MAX: ['mxx'], GLOBOPLAY: ['glb'] },
      { fetchImpl: fetchMock, pageDelayMs: 0 },
    );

    expect(lookup.checkedCount).toBe(1);
    expect(lookup.errorMessage).toBeNull();
    expect(lookup.matches).toHaveLength(1);
    expect(lookup.matches[0]).toMatchObject({
      imdbId: 'tt0555555',
      justwatchId: 'ts55',
      platforms: ['GLOBOPLAY'],
      globoplayUrl: 'https://globoplay.globo.com/exact',
      hboMaxUrl: null,
    });
  });

  it('classifies Globoplay novelas from the SHOW slice as NOVELA', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        data: {
          popularTitles: {
            pageInfo: { hasNextPage: false, endCursor: null },
            edges: [
              {
                node: {
                  id: 'ts777',
                  content: {
                    title: 'Avenida Brasil',
                    originalTitle: 'Avenida Brasil',
                    originalReleaseYear: 2012,
                    shortDescription: 'Rita busca vingança contra Carminha.',
                    fullPath: '/br/serie/avenida-brasil',
                    genres: [{ translation: 'Drama' }],
                    externalIds: { imdbId: 'tt2363213' },
                    scoring: { imdbScore: 8.3, imdbVotes: 7500 },
                  },
                  offers: [
                    {
                      monetizationType: 'FLATRATE',
                      standardWebURL: 'https://globoplay.globo.com/avenida-brasil',
                      package: { shortName: 'glb', technicalName: 'globoplay', clearName: 'Globoplay' },
                    },
                  ],
                },
              },
            ],
          },
        },
      }),
    );

    const result = await fetchJustWatchCatalogSlice('GLOBOPLAY', 'SERIES', ['glb'], {
      fetchImpl: fetchMock,
      pageDelayMs: 0,
      minImdbRating: 7.0,
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.mediaType).toBe('NOVELA');
  });
});
