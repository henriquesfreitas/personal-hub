import { describe, expect, it } from 'vitest';
import {
  ImdbCsvValidationError,
  parseImdbWatchlistCsv,
} from '../services/streaming/imdb-watchlist-service.js';

describe('imdb-watchlist-service (CSV import)', () => {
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
    expect(() => parseImdbWatchlistCsv('Const,Title\nBADID,No Match')).toThrow(
      ImdbCsvValidationError,
    );
  });

  it('sanitizes non-IMDb URLs in CSV rows to canonical IMDb title URLs and rejects unclosed quotes', () => {
    const csv = [
      'Const,Title,URL,Title Type',
      'tt0111161,The Shawshank Redemption,https://evil.example.com/phish,movie',
    ].join('\n');

    const items = parseImdbWatchlistCsv(csv);
    expect(items).toHaveLength(1);
    expect(items[0]?.imdbUrl).toBe('https://www.imdb.com/title/tt0111161/');

    expect(() => parseImdbWatchlistCsv('Const,Title\ntt0111161,"Unclosed quote')).toThrow(
      ImdbCsvValidationError,
    );
  });
});
