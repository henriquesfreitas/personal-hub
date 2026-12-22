import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyNewsFeed,
  clearNewsFeedCache,
  FEED_DESCRIPTION,
  FEED_TITLE,
  filterFeedXml,
  getClassifiedNewsFeed,
  getFilteredNewsFeed,
  mergeFeedPages,
  NEWS_FEED_CACHE_TTL_MS,
  NEWS_FEED_PAGES,
  NEWS_FEED_URL,
  normalizeCategory,
  rebrandFeedChannel,
  rewriteChannelSelfLink,
  TECNOBLOG_FEED_DESCRIPTION,
  TECNOBLOG_FEED_TITLE,
  TECNOBLOG_FEED_URL,
  TUDOCELULAR_FEED_PAGES,
  TUDOCELULAR_FEED_TITLE,
  TUDOCELULAR_FEED_URL,
} from '../services/news-feed-service.js';

const IDENTITY = {
  selfUrl: 'https://example.com/news/feed',
  siteUrl: 'https://example.com/',
};

function item(
  title: string,
  categories: string[],
  options: { link?: string; guid?: string; description?: string; contentEncoded?: string } = {},
): string {
  const link = options.link ?? `https://example.com/${encodeURIComponent(title)}`;
  const guid = options.guid ?? link;
  const categoryXml = categories
    .map((category) => `<category><![CDATA[${category}]]></category>`)
    .join('');
  const contentXml = options.contentEncoded
    ? `<content:encoded><![CDATA[${options.contentEncoded}]]></content:encoded>`
    : '';
  return `<item><title>${title}</title><link>${link}</link><pubDate>Thu, 12 Nov 2026 00:37:24 +0000</pubDate>${categoryXml}<guid isPermaLink="false">${guid}</guid><description><![CDATA[<p>${options.description ?? 'Summary text'}</p>]]></description>${contentXml}</item>`;
}

function rss(...items: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>InfoMoney</title><lastBuildDate>Thu, 12 Nov 2026 01:00:52 +0000</lastBuildDate>${items.join('')}</channel></rss>`;
}

afterEach(() => {
  clearNewsFeedCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('normalizeCategory', () => {
  it('unwraps CDATA and normalizes casing and whitespace', () => {
    expect(normalizeCategory('<![CDATA[  Day   Trade ]]>')).toBe('day trade');
    expect(normalizeCategory('  ESPORTES  ')).toBe('esportes');
  });

  it('decodes XML entities before comparing and safely ignores out-of-range numeric code points', () => {
    expect(normalizeCategory('Consumo &amp; Cia')).toBe('consumo & cia');
    expect(normalizeCategory('Bad &#x9999999; entity')).toBe('bad &#x9999999; entity');
    expect(normalizeCategory('Bad &#99999999; entity')).toBe('bad &#99999999; entity');
  });
});

describe('rewriteChannelSelfLink', () => {
  const xmlWithSelfLink =
    '<rss version="2.0"><channel><atom:link href="https://www.infomoney.com.br/feed/" rel="self" type="application/rss+xml" /><title>InfoMoney</title></channel></rss>';

  it('replaces the href of the channel atom:link rel="self"', () => {
    const rewritten = rewriteChannelSelfLink(xmlWithSelfLink, 'https://example.com/api/news/feed');

    expect(rewritten).toContain('href="https://example.com/api/news/feed"');
    expect(rewritten).toContain('rel="self"');
    expect(rewritten).toContain('type="application/rss+xml"');
    expect(rewritten).not.toContain('infomoney.com.br');
  });

  it('escapes XML-sensitive characters in the self URL', () => {
    const rewritten = rewriteChannelSelfLink(xmlWithSelfLink, 'https://example.com/feed?a=1&b=2');

    expect(rewritten).toContain('href="https://example.com/feed?a=1&amp;b=2"');
  });

  it('leaves the document untouched when there is no self link', () => {
    const xml = '<rss version="2.0"><channel><title>InfoMoney</title></channel></rss>';

    expect(rewriteChannelSelfLink(xml, 'https://example.com/api/news/feed')).toBe(xml);
  });

  it('deduplicates multiple rel="self" links in the channel head', () => {
    const xml =
      '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><atom:link href="https://tecnoblog.net/feed/" rel="self" type="application/rss+xml" /><title>Tecnoblog</title><atom:link rel="self" href="https://tecnoblog.net/feed/"/></channel></rss>';

    const rewritten = rewriteChannelSelfLink(xml, 'https://example.com/news/feed/tecnoblog');

    expect(rewritten).toContain('href="https://example.com/news/feed/tecnoblog"');
    expect(rewritten).not.toContain('tecnoblog.net');
    expect(rewritten.match(/rel="self"/g)).toHaveLength(1);
  });
});

describe('rebrandFeedChannel', () => {
  const xml = `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>InfoMoney</title><link>https://www.infomoney.com.br/</link><description>Notícias, ações e muito mais.</description><atom:link href="https://www.infomoney.com.br/feed/" rel="self" type="application/rss+xml" /><lastBuildDate>Thu, 12 Nov 2026 01:00:52 +0000</lastBuildDate><language>pt-BR</language><generator>https://wordpress.org/?v=6.9.11</generator><image><url>https://www.infomoney.com.br/favicon.png</url><title>InfoMoney</title><link>https://www.infomoney.com.br/</link></image><site xmlns="com-wordpress:feed-additions:1">161989173</site><item><title>Kept</title><link>https://www.infomoney.com.br/article/</link><guid isPermaLink="false">guid-1</guid><pubDate>Thu, 12 Nov 2026 00:37:24 +0000</pubDate></item></channel></rss>`;

  it('replaces the channel identity and removes upstream-only metadata', () => {
    const rebranded = rebrandFeedChannel(xml, IDENTITY);

    expect(rebranded).toContain(`<title>${FEED_TITLE}</title>`);
    expect(rebranded).toContain(`<description>${FEED_DESCRIPTION}</description>`);
    expect(rebranded).toContain('<link>https://example.com/</link>');
    expect(rebranded).toContain('href="https://example.com/news/feed"');
    expect(rebranded).toContain('<language>pt-BR</language>');
    expect(rebranded).toContain('<lastBuildDate>Thu, 12 Nov 2026 01:00:52 +0000</lastBuildDate>');
    // Item article links keep pointing at the upstream site by design; only
    // the channel head must stop referencing it.
    const channelHead = rebranded.slice(0, rebranded.search(/<item\b/i));
    expect(channelHead).not.toContain('infomoney');
    expect(channelHead).not.toContain('<generator>');
    expect(channelHead).not.toContain('<image>');
    expect(channelHead).not.toContain('com-wordpress');
  });

  it('keeps item titles, links, and dates untouched', () => {
    const rebranded = rebrandFeedChannel(xml, IDENTITY);

    expect(rebranded).toContain('<item><title>Kept</title><link>https://www.infomoney.com.br/article/</link>');
    expect(rebranded).toContain('<pubDate>Thu, 12 Nov 2026 00:37:24 +0000</pubDate>');
  });

  it('escapes XML-sensitive characters in the replacement values', () => {
    const plain =
      '<rss version="2.0"><channel><title>InfoMoney</title><link>https://www.infomoney.com.br/</link><description>Old description</description></channel></rss>';
    const rebranded = rebrandFeedChannel(plain, {
      selfUrl: 'https://example.com/feed?a=1&b=2',
      siteUrl: 'https://example.com/?a=1&b=2',
    });

    expect(rebranded).toContain('<link>https://example.com/?a=1&amp;b=2</link>');
  });

  it('strips WebSub hub links, deduplicates self links, and applies custom branding', () => {
    const tecnoblogXml = `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>Tecnoblog</title><atom:link href="https://tecnoblog.net/feed/" rel="self" type="application/rss+xml" /><link>https://tecnoblog.net/</link><description>tecnologia que interessa</description><atom:link rel="hub" href="https://pubsubhubbub.appspot.com"/><atom:link rel="hub" href="https://websubhub.com/hub"/><atom:link rel="self" href="https://tecnoblog.net/feed/"/><item><title>News story</title><link>https://tecnoblog.net/noticias/story/</link></item></channel></rss>`;

    const rebranded = rebrandFeedChannel(
      tecnoblogXml,
      {
        selfUrl: 'https://example.com/news/feed/tecnoblog',
        siteUrl: 'https://example.com/',
      },
      {
        title: TECNOBLOG_FEED_TITLE,
        description: TECNOBLOG_FEED_DESCRIPTION,
      },
    );

    const channelHead = rebranded.slice(0, rebranded.search(/<item\b/i));
    expect(channelHead).toContain(`<title>${TECNOBLOG_FEED_TITLE}</title>`);
    expect(channelHead).toContain(`<description>${TECNOBLOG_FEED_DESCRIPTION}</description>`);
    expect(channelHead).toContain('href="https://example.com/news/feed/tecnoblog"');
    expect(channelHead).not.toContain('tecnoblog.net');
    expect(channelHead).not.toContain('rel="hub"');
    expect(channelHead.match(/rel="self"/g)).toHaveLength(1);
    expect(rebranded).toContain('https://tecnoblog.net/noticias/story/');
  });
});

describe('filterFeedXml', () => {
  it('removes items in the excluded categories and keeps everything else', () => {
    const xml = rss(
      item('Lottery result', ['Loterias']),
      item('Sports roundup', ['esportes']),
      item('Shopping tips', ['Consumo']),
      item('Day trading guide', ['Day Trade']),
      item('Market outlook', ['Mercados', 'Investimentos']),
    );

    const filtered = filterFeedXml(xml);

    expect(filtered).not.toContain('Lottery result');
    expect(filtered).not.toContain('Sports roundup');
    expect(filtered).not.toContain('Shopping tips');
    expect(filtered).not.toContain('Day trading guide');
    expect(filtered).toContain('Market outlook');
    expect(filtered).toContain('<title>InfoMoney</title>');
    expect(filtered).toContain('<rss version="2.0">');
  });

  it('also matches the "Comsumo" spelling from the request', () => {
    const xml = rss(item('Shopping news', ['comsumo']), item('Kept news', ['Economia']));

    const filtered = filterFeedXml(xml);

    expect(filtered).not.toContain('Shopping news');
    expect(filtered).toContain('Kept news');
  });

  it('does not remove items whose category merely contains an excluded word', () => {
    const xml = rss(item('Consumption habits', ['Consumo consciente']));

    expect(filterFeedXml(xml)).toContain('Consumption habits');
  });

  it('ignores category tags inside content:encoded bodies', () => {
    const xml = rss(
      item('Market analysis', ['Mercados'], {
        contentEncoded: '<p>Reference <category>Loterias</category> text</p>',
      }),
    );

    expect(filterFeedXml(xml)).toContain('Market analysis');
  });
});

describe('mergeFeedPages', () => {
  it('merges items from later pages into the first page and deduplicates overlaps', () => {
    const page1 = rss(
      item('Newest', ['Mercados'], { guid: 'post-3' }),
      item('Boundary', ['Mercados'], { guid: 'post-2' }),
    );
    const page2 = rss(
      item('Boundary', ['Mercados'], { guid: 'post-2' }),
      item('Older story worth US$ 100 & $&', ['Economia'], { guid: 'post-1' }),
    );

    const merged = mergeFeedPages([page1, page2]);
    const classified = classifyNewsFeed(merged);

    expect(classified.included.map((entry) => entry.title)).toEqual([
      'Newest',
      'Boundary',
      'Older story worth US$ 100 & $&',
    ]);
    expect(merged).toContain('Older story worth US$ 100 & $&');
  });

  it('returns the single page untouched when only one page is provided', () => {
    const page1 = rss(item('Only one', ['Mercados']));

    expect(mergeFeedPages([page1])).toBe(page1);
  });
});

describe('classifyNewsFeed', () => {
  it('splits included and excluded stories and reports the matched categories', () => {
    const xml = rss(
      item('Lottery result', ['Loterias', 'Caixa']),
      item('Sports roundup', ['esportes']),
      item('Market outlook', ['Mercados'], { description: 'Markets closed higher.' }),
    );

    const result = classifyNewsFeed(xml);

    expect(result.title).toBe('InfoMoney');
    expect(result.lastBuildDate).toBe('Thu, 12 Nov 2026 01:00:52 +0000');
    expect(result.filter).toEqual(['Esportes', 'Loterias', 'Consumo', 'Comsumo', 'Day Trade']);

    expect(result.included.map((entry) => entry.title)).toEqual(['Market outlook']);
    expect(result.included[0]?.summary).toBe('Markets closed higher.');

    expect(result.excluded.map((entry) => entry.title)).toEqual([
      'Lottery result',
      'Sports roundup',
    ]);
    expect(result.excluded[0]?.matchedCategories).toEqual(['Loterias']);
    expect(result.excluded[1]?.matchedCategories).toEqual(['esportes']);
  });
});

describe('getClassifiedNewsFeed', () => {
  it('uses HTTPS for Tecnoblog upstream feed URL', () => {
    expect(TECNOBLOG_FEED_URL.startsWith('https://')).toBe(true);
  });

  it('fetches paginated pages, merges and deduplicates stories, caches within TTL, and re-fetches after expiry', async () => {
    const page1 = rss(
      item('Removed', ['Loterias'], { guid: 'post-3' }),
      item('Kept page 1', ['Mercados'], { guid: 'post-2' }),
    );
    const page2 = rss(
      item('Kept page 1', ['Mercados'], { guid: 'post-2' }),
      item('Kept page 2', ['Economia'], { guid: 'post-1' }),
    );
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = url.includes('paged=2') ? page2 : page1;
      return Promise.resolve(new Response(body, { status: 200 }));
    });

    let currentTime = 1_000_000;
    const now = () => currentTime;

    const first = await getClassifiedNewsFeed({ fetchImpl: fetchMock, pages: 2, now }, IDENTITY);

    expect(fetchMock).toHaveBeenNthCalledWith(1, NEWS_FEED_URL, expect.any(Object));
    expect(fetchMock).toHaveBeenNthCalledWith(2, `${NEWS_FEED_URL}?paged=2`, expect.any(Object));
    expect(first.included.map((entry) => entry.title)).toEqual(['Kept page 1', 'Kept page 2']);
    expect(first.excluded.map((entry) => entry.title)).toEqual(['Removed']);
    expect(first.xml).toContain('Kept page 1');
    expect(first.xml).toContain('Kept page 2');
    expect(first.xml).not.toContain('Removed');

    // Second call within TTL hits the cache instead of re-fetching upstream
    currentTime += NEWS_FEED_CACHE_TTL_MS - 1_000;
    await getClassifiedNewsFeed({ fetchImpl: fetchMock, pages: 2, now }, IDENTITY);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Call after TTL expires re-fetches upstream
    currentTime += 2_000;
    await getClassifiedNewsFeed({ fetchImpl: fetchMock, pages: 2, now }, IDENTITY);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('coalesces concurrent in-flight requests for the same source into a single upstream fetch', async () => {
    let resolveFetch!: (value: Response) => void;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const req1 = getFilteredNewsFeed({ source: 'tecnoblog', fetchImpl: fetchMock }, IDENTITY);
    const req2 = getFilteredNewsFeed({ source: 'tecnoblog', fetchImpl: fetchMock }, IDENTITY);
    const req3 = getFilteredNewsFeed({ source: 'tecnoblog', fetchImpl: fetchMock }, IDENTITY);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolveFetch(new Response(rss(item('Story', ['Tech'])), { status: 200 }));

    const [r1, r2, r3] = await Promise.all([req1, req2, req3]);
    expect(r1).toContain('Story');
    expect(r2).toBe(r1);
    expect(r3).toBe(r1);
  });

  it('bounds upstream feed page reads to maxPageBytes', async () => {
    const oversized = rss(item('Visible', ['Mercados'])) + '<!-- ' + 'A'.repeat(2000) + ' -->';
    const fetchMock = vi.fn().mockResolvedValue(new Response(oversized, { status: 200 }));

    await expect(
      getFilteredNewsFeed(
        { source: 'tecnoblog', fetchImpl: fetchMock, maxPageBytes: 20, cacheTtlMs: 0 },
        IDENTITY,
      ),
    ).rejects.toThrow('unexpected payload');
  });

  it('fetches NEWS_FEED_PAGES pages by default', async () => {
    const xml = rss(item('Kept', ['Mercados']));
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response(xml, { status: 200 })));

    await getFilteredNewsFeed({ fetchImpl: fetchMock }, IDENTITY);

    expect(fetchMock).toHaveBeenCalledTimes(NEWS_FEED_PAGES);
    expect(fetchMock).toHaveBeenNthCalledWith(1, NEWS_FEED_URL, expect.any(Object));
    expect(fetchMock).toHaveBeenNthCalledWith(
      NEWS_FEED_PAGES,
      `${NEWS_FEED_URL}?paged=${String(NEWS_FEED_PAGES)}`,
      expect.any(Object),
    );
  });

  it('keeps page 1 and other successful pages when a secondary page fails', async () => {
    const warnLog = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page1 = rss(item('From page 1', ['Mercados'], { guid: 'p1' }));
    const page3 = rss(item('From page 3', ['Economia'], { guid: 'p3' }));
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('paged=2')) {
        return Promise.resolve(new Response('unavailable', { status: 503 }));
      }
      if (url.includes('paged=3')) {
        return Promise.resolve(new Response(page3, { status: 200 }));
      }
      return Promise.resolve(new Response(page1, { status: 200 }));
    });

    const result = await getClassifiedNewsFeed({ fetchImpl: fetchMock, pages: 3 }, IDENTITY);

    expect(result.included.map((entry) => entry.title)).toEqual(['From page 1', 'From page 3']);
    expect(warnLog).toHaveBeenCalledOnce();
  });

  it('rejects when page 1 of the upstream feed responds with an error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => Promise.resolve(new Response('nope', { status: 503 }))),
    );

    await expect(getFilteredNewsFeed({}, IDENTITY)).rejects.toThrow('status 503');
    await expect(getClassifiedNewsFeed({}, IDENTITY)).rejects.toThrow('status 503');
  });

  it('rejects when page 1 of the upstream payload is not an RSS document', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(() => Promise.resolve(new Response('<html></html>', { status: 200 }))),
    );

    await expect(getFilteredNewsFeed({}, IDENTITY)).rejects.toThrow('unexpected payload');
    await expect(getClassifiedNewsFeed({}, IDENTITY)).rejects.toThrow('unexpected payload');
  });

  it('fetches Tecnoblog as a single page and excludes /achados/ promos and /publieditoriais/ without false positives on legacy GUIDs', async () => {
    const tecnoblogRss = rss(
      item('Chega pro Natal: Galaxy Z Fold 8 atinge menor preço que já vimos', ['Celulares', 'Samsung'], {
        link: 'https://tecnoblog.net/achados/chega-pro-natal-galaxy-z-fold-8-atinge-menor-preco-que-ja-vimos/',
        guid: 'https://tecnoblog.net/?post_type=achados&#038;p=962646',
      }),
      item('Motorola Razr 60 cai para menos de R$ 2.900 em até 12x na Amazon', ['Celulares', 'Amazon'], {
        link: 'https://tecnoblog.net/achados/motorola-razr-60-cai-para-menos-de-r-2-900-em-ate-12x-na-amazon/',
        guid: 'https://tecnoblog.net/?post_type=achados&#038;p=962725',
      }),
      item('Qual é o melhor notebook para criadores de conteúdo?', ['Computadores'], {
        link: 'https://tecnoblog.net/publieditoriais/qual-e-o-melhor-notebook-para-criadores/',
        guid: 'https://tecnoblog.net/?post_type=publieditoriais&#038;p=961879',
      }),
      item('Motorola Razr 27 está a caminho do Brasil', ['Celulares'], {
        link: 'https://tecnoblog.net/noticias/motorola-razr-27-esta-a-caminho-do-brasil/',
        guid: 'https://tecnoblog.net/?post_type=achados&#038;p=961000',
      }),
      item('PS5 vai bem e Sony não tem pressa para lançar o PS6', ['Jogos'], {
        link: 'https://tecnoblog.net/noticias/ps5-vai-bem-e-sony-nao-tem-pressa-para-lancar-o-ps6/',
        guid: 'https://tecnoblog.net/?post_type=noticias&#038;p=962914',
      }),
    );

    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response(tecnoblogRss, { status: 200 })));

    const result = await getClassifiedNewsFeed(
      { source: 'tecnoblog', fetchImpl: fetchMock },
      { selfUrl: 'https://example.com/news/feed/tecnoblog', siteUrl: 'https://example.com/' },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(TECNOBLOG_FEED_URL, expect.any(Object));
    expect(result.source).toBe('tecnoblog');
    expect(result.feedPath).toBe('/news/feed/tecnoblog');
    expect(result.title).toBe(TECNOBLOG_FEED_TITLE);
    expect(result.filter).toEqual(['/achados/', '/publieditoriais/']);
    expect(result.included.map((entry) => entry.title)).toEqual([
      'Motorola Razr 27 está a caminho do Brasil',
      'PS5 vai bem e Sony não tem pressa para lançar o PS6',
    ]);
    expect(result.excluded.map((entry) => entry.title)).toEqual([
      'Chega pro Natal: Galaxy Z Fold 8 atinge menor preço que já vimos',
      'Motorola Razr 60 cai para menos de R$ 2.900 em até 12x na Amazon',
      'Qual é o melhor notebook para criadores de conteúdo?',
    ]);
    expect(result.excluded[0]?.matchedCategories).toEqual(['/achados/']);
    expect(result.excluded[2]?.matchedCategories).toEqual(['/publieditoriais/']);
    expect(result.xml).not.toContain('Galaxy Z Fold 8');
    expect(result.xml).not.toContain('Motorola Razr 60');
    expect(result.xml).not.toContain('melhor notebook');
    expect(result.xml).toContain('Motorola Razr 27');
    expect(result.xml).toContain('PS5 vai bem');
  });

  it('fetches paginated TudoCelular pages, deduplicates categories, and excludes promos and security patches while keeping regular tech and cybersecurity news', async () => {
    const page1 = rss(
      item('Oferta! Moto G86 de 256 GB com preço imperdível e parcelamento em até 21x na Amazon', ['Motorola', 'Motorola'], {
        link: 'https://www.tudocelular.com/motorola/noticias/n270011/oferta-moto-g86-de-256-gb-amazon-20122026.html',
        guid: 'tc-1',
        description: 'O smartphone da Motorola conta com tela OLED e preço imbatível em oferta.',
      }),
      item('Dupla perfeita: Motorola Edge 70 Pro com Buds 2 bate menor preço com cupom', ['Motorola', 'Motorola'], {
        link: 'https://www.tudocelular.com/motorola/noticias/n269986/motorola-edge-70-pro-buds-2-preco-cupom.html',
        guid: 'tc-2',
        description: 'Tenha o ecossistema completo da Motorola com esta oferta imperdível.',
      }),
      item('Preço arrasador! Apple iPhone Air entra em promoção com design ultrafino e 512 GB de espaço', ['Apple', 'Apple'], {
        link: 'https://www.tudocelular.com/apple/noticias/n269968/apple-iphone-air-oferta-desconto.html',
        guid: 'tc-3',
        description: 'Confira onde comprar o Apple iPhone Air de 512 GB pelo melhor preço no mercado brasileiro.',
      }),
      item('Galaxy A57, A56 e mais 5 celulares recebem 97 correções de segurança no último patch de 2026', ['Software', 'Samsung'], {
        link: 'https://www.tudocelular.com/software/noticias/n269904/galaxy-a57-a56-galaxy-a-patch-dezembro-2026.html',
        guid: 'tc-4',
        description: 'Samsung libera patch de dezembro de 2026 para Galaxy A57, A56 e outros cinco celulares.',
      }),
      item('Samsung corrige 74 falhas nos Galaxy S24 e S23 com pacote de dezembro', ['Segurança', 'Samsung'], {
        link: 'https://www.tudocelular.com/seguranca/noticias/n269948/samsung-galaxy-s24-s23-pacote-dezembro-2026.html',
        guid: 'tc-5',
        description: 'Samsung inicia o pacote de dezembro de 2026 com 74 correções de segurança.',
      }),
      item('1Password revela como foi hackeada e dados de usuários foram vazados em ataque recente', ['Segurança', 'Segurança'], {
        link: 'https://www.tudocelular.com/seguranca/noticias/n269977/1password-hackeada-dados-usuarios-vazados.html',
        guid: 'tc-6',
        description: 'Megavazamento do 1Password afetou milhares de usuários.',
      }),
    );

    const page2 = rss(
      item('iPad mini 8: desmonte do tablet com tela OLED revela downgrade e reparos facilitados', ['Curiosidade', 'Apple'], {
        link: 'https://www.tudocelular.com/curiosidade/noticias/n270014/ipad-mini-8-desmonte-do-ifixit.html',
        guid: 'tc-7',
        description: 'Desmontagem realizada pela iFixit revelou melhorias na construção interna.',
      }),
      item('Moto G37: celular 5G barato para passar o dia longe da tomada | Análise / Review', ['Motorola', 'Motorola'], {
        link: 'https://www.tudocelular.com/motorola/noticias/n269912/analise-motorola-moto-g37-review.html',
        guid: 'tc-8',
        description: 'Confira a análise completa do TudoCelular.',
      }),
    );

    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = url.includes('paged=2') ? page2 : page1;
      return Promise.resolve(new Response(body, { status: 200 }));
    });

    const result = await getClassifiedNewsFeed(
      { source: 'tudocelular', fetchImpl: fetchMock },
      { selfUrl: 'https://example.com/news/feed/tudocelular', siteUrl: 'https://example.com/' },
    );

    expect(fetchMock).toHaveBeenCalledTimes(TUDOCELULAR_FEED_PAGES);
    expect(fetchMock).toHaveBeenNthCalledWith(1, TUDOCELULAR_FEED_URL, expect.any(Object));
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${TUDOCELULAR_FEED_URL}?paged=2`,
      expect.any(Object),
    );
    expect(result.source).toBe('tudocelular');
    expect(result.feedPath).toBe('/news/feed/tudocelular');
    expect(result.title).toBe(TUDOCELULAR_FEED_TITLE);
    expect(result.filter).toEqual(['Promoções', 'Pacote de segurança']);
    expect(result.included.map((entry) => entry.title)).toEqual([
      '1Password revela como foi hackeada e dados de usuários foram vazados em ataque recente',
      'iPad mini 8: desmonte do tablet com tela OLED revela downgrade e reparos facilitados',
      'Moto G37: celular 5G barato para passar o dia longe da tomada | Análise / Review',
    ]);
    // Duplicate <category> entries in TudoCelular XML are deduplicated
    expect(result.included[0]?.categories).toEqual(['Segurança']);
    expect(result.included[2]?.categories).toEqual(['Motorola']);
    expect(result.excluded.map((entry) => ({ title: entry.title, matched: entry.matchedCategories }))).toEqual([
      {
        title: 'Oferta! Moto G86 de 256 GB com preço imperdível e parcelamento em até 21x na Amazon',
        matched: ['Promoções'],
      },
      {
        title: 'Dupla perfeita: Motorola Edge 70 Pro com Buds 2 bate menor preço com cupom',
        matched: ['Promoções'],
      },
      {
        title: 'Preço arrasador! Apple iPhone Air entra em promoção com design ultrafino e 512 GB de espaço',
        matched: ['Promoções'],
      },
      {
        title: 'Galaxy A57, A56 e mais 5 celulares recebem 97 correções de segurança no último patch de 2026',
        matched: ['Pacote de segurança'],
      },
      {
        title: 'Samsung corrige 74 falhas nos Galaxy S24 e S23 com pacote de dezembro',
        matched: ['Pacote de segurança'],
      },
    ]);
    expect(result.xml).not.toContain('Moto G86');
    expect(result.xml).not.toContain('Edge 70 Pro');
    expect(result.xml).not.toContain('iPhone Air');
    expect(result.xml).not.toContain('patch de 2026');
    expect(result.xml).toContain('1Password');
    expect(result.xml).toContain('iPad mini 8');
  });
});
