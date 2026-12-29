import { describe, expect, it, vi } from 'vitest';
import {
  buildPelandoStoreUrl,
  fetchCouponsForStores,
  MELHORES_CARTOES_COUPONS_URL,
} from '../services/promotions/promotion-coupon-fetcher.js';
import type { StoreCouponTarget } from '../services/promotions/promotion-coupon-types.js';

const publicDns = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

const amazonTarget: StoreCouponTarget = {
  storeKey: 'amazon_br',
  displayName: 'Amazon BR',
  melhoresCartoesSlugs: ['amazon'],
  pelandoSlug: 'amazon',
};

const mcHtmlWithAmazon = `
  <html><body>
    <div class="cupom-card" data-loja="amazon">
      <h3>10% OFF em eletrônicos na Amazon</h3>
      <span class="codigo">TECH10</span>
      <p>Válido acima de R$ 200</p>
    </div>
    <script>
      window.__COUPONS__ = [{
        "store": "amazon",
        "code": "TECH10",
        "title": "10% OFF em eletrônicos na Amazon",
        "description": "Desconto de 10% em eletrônicos selecionados"
      }];
    </script>
  </body></html>
`;

const pelandoHtmlWithAmazon = `
  <html><body>
    <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          coupons: [
            {
              id: 'p-1',
              code: 'TECH10',
              title: '10% OFF Amazon',
              description: 'Cupom de 10% com descrição mais completa na loja Amazon BR',
              discount: '10% OFF',
              minSpend: 150,
            },
            {
              id: 'p-2',
              code: 'LIVROS20',
              title: 'R$ 20 OFF em livros',
              description: 'Acima de R$ 100',
            },
          ],
        },
      },
    })}</script>
  </body></html>
`;

describe('promotion-coupon-fetcher', () => {
  it('builds encoded Pelando store URLs', () => {
    expect(buildPelandoStoreUrl('mercado livre')).toBe(
      'https://www.pelando.com.br/cupons-de-descontos/mercado%20livre',
    );
  });

  it('returns empty results immediately when targets are empty or only "other"', async () => {
    const fetchFn = vi.fn();
    const res = await fetchCouponsForStores(
      [{ storeKey: 'other', displayName: 'Other', melhoresCartoesSlugs: [], pelandoSlug: null }],
      { fetchFn, dnsLookup: publicDns, delayMs: 0 },
    );

    expect(res).toEqual({ coupons: [], sourceLogs: [] });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('fetches Melhores Cartões and Pelando directly and logs per-source results', async () => {
    const fetchFn = vi.fn().mockImplementation(async (url: string) => {
      if (url === MELHORES_CARTOES_COUPONS_URL) {
        return new Response(mcHtmlWithAmazon, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (url === buildPelandoStoreUrl('amazon')) {
        return new Response(pelandoHtmlWithAmazon, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('Not found', { status: 404 });
    });

    const result = await fetchCouponsForStores([amazonTarget, amazonTarget], {
      fetchFn,
      dnsLookup: publicDns,
      env: {},
      delayMs: 0,
      now: () => new Date('2026-12-20T12:00:00.000Z'),
    });

    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result.sourceLogs).toHaveLength(2);
    expect(result.sourceLogs[0]).toMatchObject({
      source: 'MELHORES_CARTOES',
      status: 'OK',
      provider: 'direct',
    });
    expect(result.sourceLogs[1]).toMatchObject({
      source: 'PELANDO',
      storeKey: 'amazon_br',
      status: 'OK',
      provider: 'direct',
    });
  });

  it('falls back to ScraperAPI when direct fetch is blocked and redacts API key on errors', async () => {
    const fetchFn = vi
      .fn()
      // Melhores Cartões direct -> 403 Cloudflare block
      .mockResolvedValueOnce(
        new Response('<html><body>Attention Required! | Cloudflare</body></html>', { status: 403 }),
      )
      // Melhores Cartões ScraperAPI -> 200 OK
      .mockResolvedValueOnce(new Response(mcHtmlWithAmazon, { status: 200 }))
      // Pelando direct -> 500 error
      .mockResolvedValueOnce(new Response('Server error', { status: 500 }))
      // Pelando ScraperAPI -> throws network error containing the key
      .mockRejectedValueOnce(new Error('Failed calling https://api.scraperapi.com/?api_key=SECRET_KEY_123'));

    const result = await fetchCouponsForStores([amazonTarget], {
      fetchFn,
      dnsLookup: publicDns,
      env: { SCRAPER_API_KEY: 'SECRET_KEY_123' },
      delayMs: 0,
    });

    expect(result.sourceLogs[0]).toMatchObject({
      source: 'MELHORES_CARTOES',
      status: 'OK',
      provider: 'scraperapi',
    });
    expect(result.sourceLogs[1]).toMatchObject({
      source: 'PELANDO',
      status: 'ERROR',
      provider: 'direct',
    });
    expect(result.sourceLogs[1]?.errorMessage).not.toContain('SECRET_KEY_123');
  });

  it('records direct BLOCKED and network ERROR states when SCRAPER_API_KEY is not configured', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('<html><body>Please verify you are a human - captcha</body></html>', { status: 403 }),
      )
      .mockRejectedValueOnce(new Error('socket hang up'));

    const result = await fetchCouponsForStores([amazonTarget], {
      fetchFn,
      dnsLookup: publicDns,
      env: {},
      delayMs: 0,
    });

    expect(result.sourceLogs[0]).toMatchObject({
      source: 'MELHORES_CARTOES',
      status: 'BLOCKED',
      couponsFound: 0,
    });
    expect(result.sourceLogs[1]).toMatchObject({
      source: 'PELANDO',
      status: 'ERROR',
      couponsFound: 0,
      errorMessage: expect.stringContaining('socket hang up'),
    });
  });
});
