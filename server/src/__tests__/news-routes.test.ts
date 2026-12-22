import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express, { type Application } from 'express';
import { createNewsApiRouter, createPublicNewsFeedRouter } from '../routes/news-routes.js';
import { errorHandler } from '../middleware/error-middleware.js';
import {
  clearNewsFeedCache,
  TECNOBLOG_FEED_TITLE,
  TUDOCELULAR_FEED_TITLE,
} from '../services/news-feed-service.js';

function buildApp(): Application {
  const app = express();
  app.use(createPublicNewsFeedRouter());
  app.use('/api/news', createNewsApiRouter());
  app.use(errorHandler);
  return app;
}

const FEED = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>InfoMoney</title><link>https://www.infomoney.com.br/</link><description>Notícias do InfoMoney.</description><atom:link href="https://www.infomoney.com.br/feed/" rel="self" type="application/rss+xml" /><lastBuildDate>Thu, 12 Nov 2026 01:00:52 +0000</lastBuildDate><generator>https://wordpress.org/?v=6.9.11</generator><image><url>https://www.infomoney.com.br/favicon.png</url><title>InfoMoney</title></image><site xmlns="com-wordpress:feed-additions:1">161989173</site><item><title>Removed</title><link>https://example.com/removed</link><category><![CDATA[Loterias]]></category></item><item><title>Kept</title><link>https://example.com/kept</link><category><![CDATA[Mercados]]></category></item></channel></rss>`;

const FEED_PAGE_2 = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>InfoMoney</title><item><title>Older Kept</title><link>https://example.com/older-kept</link><category><![CDATA[Economia]]></category></item></channel></rss>`;

const TECNOBLOG_FEED = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>Tecnoblog</title><atom:link href="https://tecnoblog.net/feed/" rel="self" type="application/rss+xml" /><link>https://tecnoblog.net/</link><description>tecnologia que interessa</description><atom:link rel="hub" href="https://pubsubhubbub.appspot.com"/><atom:link rel="self" href="https://tecnoblog.net/feed/"/><item><title>Galaxy Z Fold 8 em oferta</title><link>https://tecnoblog.net/achados/galaxy-z-fold-8/</link><category><![CDATA[Celulares]]></category></item><item><title>Publi notebook</title><link>https://tecnoblog.net/publieditoriais/notebook/</link><category><![CDATA[Computadores]]></category></item><item><title>Sony não tem pressa para PS6</title><link>https://tecnoblog.net/noticias/sony-ps6/</link><category><![CDATA[Jogos]]></category></item></channel></rss>`;

const TUDOCELULAR_FEED = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>Tudocelular.com</title><atom:link href="https://www.tudocelular.com/feed/" rel="self" type="application/rss+xml" /><link>https://www.tudocelular.com</link><description>O site brasileiro de Telefonia</description><generator>https://www.tudocelular.com/</generator><item><title>Oferta! Moto G86 de 256 GB na Amazon</title><link>https://www.tudocelular.com/motorola/noticias/n270011/oferta-moto-g86-de-256-gb-amazon-20122026.html</link><category><![CDATA[Motorola]]></category><description><![CDATA[Em oferta imperdível.]]></description></item><item><title>Galaxy A57 recebe 97 correções de segurança no último patch de 2026</title><link>https://www.tudocelular.com/software/noticias/n269904/galaxy-a57-a56-galaxy-a-patch-dezembro-2026.html</link><category><![CDATA[Software]]></category><description><![CDATA[Samsung libera patch de dezembro de 2026.]]></description></item><item><title>iPad mini 8: desmonte revela tela OLED</title><link>https://www.tudocelular.com/curiosidade/noticias/n270014/ipad-mini-8-desmonte-do-ifixit.html</link><category><![CDATA[Curiosidade]]></category><description><![CDATA[Desmontagem da iFixit.]]></description></item></channel></rss>`;

function mockPaginatedFeed(page1 = FEED, page2 = FEED_PAGE_2): ReturnType<typeof vi.fn> {
  return vi.fn().mockImplementation((input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('tecnoblog')) {
      return Promise.resolve(new Response(TECNOBLOG_FEED, { status: 200 }));
    }
    if (url.includes('tudocelular')) {
      return Promise.resolve(new Response(TUDOCELULAR_FEED, { status: 200 }));
    }
    const body = url.includes('paged=2') ? page2 : page1;
    return Promise.resolve(new Response(body, { status: 200 }));
  });
}

beforeEach(() => {
  clearNewsFeedCache();
  vi.stubEnv('CORS_ORIGIN', 'https://finance.example.com');
});

afterEach(() => {
  clearNewsFeedCache();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /news/feed', () => {
  it('returns the filtered, rebranded InfoMoney feed as RSS without requiring authentication', async () => {
    vi.stubGlobal('fetch', mockPaginatedFeed());
    const app = buildApp();

    const response = await request(app)
      .get('/news/feed')
      .set('Host', 'finance.example.com');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/rss+xml');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.text).toContain('Kept');
    expect(response.text).toContain('Older Kept');
    expect(response.text).not.toContain('Removed');
  });

  it('rebrands the channel head using configured origin and ignores spoofed Host headers', async () => {
    vi.stubGlobal('fetch', mockPaginatedFeed());
    const app = buildApp();

    const response = await request(app)
      .get('/news/feed')
      .set('Host', 'evil.attacker.example');

    expect(response.text).toContain('<title>Finance Manager News</title>');
    expect(response.text).toContain('<link>https://finance.example.com/</link>');
    expect(response.text).toContain(
      'href="https://finance.example.com/news/feed" rel="self"',
    );
    expect(response.text).not.toContain('evil.attacker.example');
    expect(response.text).not.toContain('infomoney');
    expect(response.text).not.toContain('<generator>');
    expect(response.text).not.toContain('<image>');
    expect(response.text).not.toContain('com-wordpress');
  });

  it('serves the filtered, rebranded Tecnoblog RSS at /news/feed/tecnoblog', async () => {
    vi.stubGlobal('fetch', mockPaginatedFeed());
    const app = buildApp();

    const response = await request(app).get('/news/feed/tecnoblog');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/rss+xml');
    expect(response.text).toContain(`<title>${TECNOBLOG_FEED_TITLE}</title>`);
    expect(response.text).toContain(
      'href="https://finance.example.com/news/feed/tecnoblog" rel="self"',
    );
    expect(response.text).not.toContain('rel="hub"');
    expect(response.text).not.toContain('Galaxy Z Fold 8 em oferta');
    expect(response.text).not.toContain('Publi notebook');
    expect(response.text).toContain('Sony não tem pressa para PS6');
  });

  it('serves the filtered, rebranded TudoCelular RSS at /news/feed/tudocelular', async () => {
    vi.stubGlobal('fetch', mockPaginatedFeed());
    const app = buildApp();

    const response = await request(app).get('/news/feed/tudocelular');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/rss+xml');
    expect(response.text).toContain(`<title>${TUDOCELULAR_FEED_TITLE}</title>`);
    expect(response.text).toContain(
      'href="https://finance.example.com/news/feed/tudocelular" rel="self"',
    );
    expect(response.text).not.toContain('<generator>');
    expect(response.text).not.toContain('Moto G86');
    expect(response.text).not.toContain('patch de 2026');
    expect(response.text).toContain('iPad mini 8');
  });

  it('returns 404 for unknown /news/feed/:source slugs and 400 for invalid ?source', async () => {
    const app = buildApp();

    const missingSlug = await request(app).get('/news/feed/unknown');
    expect(missingSlug.status).toBe(404);

    const invalidQuery = await request(app).get('/news/feed?source=unknown');
    expect(invalidQuery.status).toBe(400);
  });
});

describe('GET /api/news', () => {
  it('returns included and excluded InfoMoney stories plus the active filter by default', async () => {
    vi.stubGlobal('fetch', mockPaginatedFeed());
    const app = buildApp();

    const response = await request(app).get('/api/news');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({
      source: 'infomoney',
      feedPath: '/news/feed',
      title: 'Finance Manager News',
      filter: ['Esportes', 'Loterias', 'Consumo', 'Comsumo', 'Day Trade'],
      included: [
        { title: 'Kept', categories: ['Mercados'] },
        { title: 'Older Kept', categories: ['Economia'] },
      ],
      excluded: [{ title: 'Removed', matchedCategories: ['Loterias'] }],
    });
    expect(response.body.xml).toContain('Kept');
    expect(response.body.xml).toContain('Older Kept');
    expect(response.body.xml).not.toContain('Removed');
    expect(response.body.xml).toContain('<title>Finance Manager News</title>');
    expect(response.body.xml).not.toContain('infomoney');
  });

  it('returns classified Tecnoblog stories when ?source=tecnoblog is requested', async () => {
    vi.stubGlobal('fetch', mockPaginatedFeed());
    const app = buildApp();

    const response = await request(app)
      .get('/api/news?source=tecnoblog')
      .set('Host', 'finance.example.com');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      source: 'tecnoblog',
      feedPath: '/news/feed/tecnoblog',
      title: TECNOBLOG_FEED_TITLE,
      filter: ['/achados/', '/publieditoriais/'],
      included: [{ title: 'Sony não tem pressa para PS6' }],
      excluded: [
        { title: 'Galaxy Z Fold 8 em oferta', matchedCategories: ['/achados/'] },
        { title: 'Publi notebook', matchedCategories: ['/publieditoriais/'] },
      ],
    });
    expect(response.body.xml).toContain(
      'href="https://finance.example.com/news/feed/tecnoblog" rel="self"',
    );
  });

  it('returns classified TudoCelular stories when ?source=tudocelular is requested', async () => {
    vi.stubGlobal('fetch', mockPaginatedFeed());
    const app = buildApp();

    const response = await request(app)
      .get('/api/news?source=tudocelular')
      .set('Host', 'finance.example.com');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      source: 'tudocelular',
      feedPath: '/news/feed/tudocelular',
      title: TUDOCELULAR_FEED_TITLE,
      filter: ['Promoções', 'Pacote de segurança'],
      included: [{ title: 'iPad mini 8: desmonte revela tela OLED' }],
      excluded: [
        { title: 'Oferta! Moto G86 de 256 GB na Amazon', matchedCategories: ['Promoções'] },
        {
          title: 'Galaxy A57 recebe 97 correções de segurança no último patch de 2026',
          matchedCategories: ['Pacote de segurança'],
        },
      ],
    });
  });

  it('returns 400 when ?source is invalid', async () => {
    const app = buildApp();

    const response = await request(app).get('/api/news?source=invalid');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'Unsupported news feed source' });
  });

  it('returns 502 when the upstream feed cannot be loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => Promise.resolve(new Response('nope', { status: 503 }))),
    );
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = buildApp();

    const response = await request(app).get('/api/news');

    expect(response.status).toBe(502);
    expect(response.body).toEqual({ error: 'Unable to load the news feed' });
    expect(errorLog).toHaveBeenCalledOnce();
  });
});
