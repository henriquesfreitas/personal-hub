import { describe, expect, it } from 'vitest';
import { classifyStreamingMediaType } from '../services/streaming/novela-classifier.js';

describe('novela-classifier', () => {
  it('never reclassifies MOVIE titles', () => {
    expect(
      classifyStreamingMediaType({
        baseMediaType: 'MOVIE',
        title: 'Avenida Brasil',
        genres: ['Novela', 'Soap'],
        synopsis: 'Uma novela clássica.',
        platforms: ['GLOBOPLAY'],
      }),
    ).toBe('MOVIE');
  });

  it('detects novelas from Soap/Novela genres', () => {
    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Alguma Trama Nova',
        genres: ['Drama', 'Soap'],
        platforms: ['GLOBOPLAY'],
      }),
    ).toBe('NOVELA');
  });

  it('detects novelas from synopsis and URL cues while ignoring novela gráfica', () => {
    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Trama Inédita',
        synopsis: 'Telenovela das nove exibida pela TV Globo.',
        platforms: ['GLOBOPLAY'],
      }),
    ).toBe('NOVELA');

    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Outra Trama',
        platformUrl: 'https://globoplay.globo.com/novelas/outra-trama/',
        platforms: ['GLOBOPLAY'],
      }),
    ).toBe('NOVELA');

    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Sandman',
        originalTitle: 'The Sandman',
        synopsis: 'Baseado na famosa novela gráfica de Neil Gaiman.',
        platforms: ['HBO_MAX'],
      }),
    ).toBe('SERIES');
  });

  it('detects classic Globoplay novelas and disambiguates English originals with colliding PT names', () => {
    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Avenida Brasil',
        originalTitle: 'Avenida Brasil',
        genres: ['Drama'],
        platforms: ['GLOBOPLAY'],
      }),
    ).toBe('NOVELA');

    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Império',
        originalTitle: 'Império',
        genres: ['Drama'],
        platforms: ['GLOBOPLAY'],
      }),
    ).toBe('NOVELA');

    // English show "Empire" localized as "Império" must remain SERIES
    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Império',
        originalTitle: 'Empire',
        genres: ['Drama', 'Music'],
        platforms: ['GLOBOPLAY'],
      }),
    ).toBe('SERIES');

    // Regular Brazilian series on Globoplay must remain SERIES
    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Os Outros',
        originalTitle: 'Os Outros',
        genres: ['Drama'],
        synopsis: 'Dois casais vizinhos entram em conflito após uma briga entre seus filhos.',
        platforms: ['GLOBOPLAY'],
      }),
    ).toBe('SERIES');

    // International series must remain SERIES
    expect(
      classifyStreamingMediaType({
        baseMediaType: 'SERIES',
        title: 'Breaking Bad',
        originalTitle: 'Breaking Bad',
        genres: ['Crime', 'Drama'],
        platforms: ['HBO_MAX'],
      }),
    ).toBe('SERIES');
  });
});
