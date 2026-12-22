import { describe, expect, it } from 'vitest';
import {
  calculateEstimatedCouponPrice,
  extractAmazonOnPageCoupon,
  parseCouponDiscountRules,
  parseMelhoresCartoesHtml,
  parsePelandoStoreHtml,
  resolveStoreCouponTarget,
} from '../services/promotions/promotion-coupon-parsers.js';

describe('promotion-coupon-parsers', () => {
  it('resolves canonical store targets for Amazon, Magalu, and OTHER Brazilian retailers', () => {
    expect(
      resolveStoreCouponTarget('https://www.amazon.com.br/dp/B09TMN58KL', 'AMAZON_BR'),
    ).toMatchObject({
      storeKey: 'amazon',
      pelandoSlug: 'amazon',
      melhoresCartoesSlugs: ['amazon'],
    });

    expect(
      resolveStoreCouponTarget('https://www.magazineluiza.com.br/tv/p/12345/', 'MAGALU'),
    ).toMatchObject({
      storeKey: 'magalu',
      pelandoSlug: 'magalu',
    });

    expect(
      resolveStoreCouponTarget('https://produto.mercadolivre.com.br/MLB-123', 'OTHER'),
    ).toMatchObject({
      storeKey: 'mercadolivre',
      pelandoSlug: 'mercado-livre',
    });

    expect(
      resolveStoreCouponTarget('https://www.kabum.com.br/produto/12345', 'OTHER'),
    ).toMatchObject({
      storeKey: 'kabum',
      pelandoSlug: 'kabum',
    });

    expect(
      resolveStoreCouponTarget('https://www.oster.com.br/cafeteira/p', 'OTHER'),
    ).toMatchObject({
      storeKey: 'oster',
      melhoresCartoesSlugs: ['oster'],
      pelandoSlug: null,
    });
  });

  it('parses percentage, fixed, min spend, and max discount cap rules', () => {
    expect(
      parseCouponDiscountRules(
        '15% OFF - limitado a R$ 40 - em compras a partir de R$ 199',
      ),
    ).toEqual({
      discountType: 'PERCENTAGE',
      discountValue: 15,
      minSpend: 199,
      maxDiscount: 40,
    });

    expect(
      parseCouponDiscountRules(
        'Cupom Magazine Luiza R$ 300 OFF em compras acima de R$ 3.000',
      ),
    ).toEqual({
      discountType: 'FIXED',
      discountValue: 300,
      minSpend: 3000,
      maxDiscount: null,
    });

    expect(
      parseCouponDiscountRules('R$50 de desconto acima de R$150'),
    ).toEqual({
      discountType: 'FIXED',
      discountValue: 50,
      minSpend: 150,
      maxDiscount: null,
    });
  });

  it('calculates estimated discounted price respecting minimum spend and cap', () => {
    expect(
      calculateEstimatedCouponPrice(1000, {
        discountType: 'PERCENTAGE',
        discountValue: 15,
        minSpend: 199,
        maxDiscount: 40,
      }),
    ).toEqual({ estimatedPrice: 960, meetsMinSpend: true });

    expect(
      calculateEstimatedCouponPrice(150, {
        discountType: 'PERCENTAGE',
        discountValue: 15,
        minSpend: 199,
        maxDiscount: 40,
      }),
    ).toEqual({ estimatedPrice: null, meetsMinSpend: false });

    expect(
      calculateEstimatedCouponPrice(3500, {
        discountType: 'FIXED',
        discountValue: 300,
        minSpend: 3000,
        maxDiscount: null,
      }),
    ).toEqual({ estimatedPrice: 3200, meetsMinSpend: true });
  });

  it('parses window.mcCupons from Melhores Cartões HTML and skips expired entries', () => {
    const html = `<!doctype html><html><body><script>
      window.mcCupons = [
        {
          "id": 2045,
          "title": "Mercado Livre",
          "code": "NATAL15",
          "store": { "slug": "mercadolivre", "name": "Mercado Livre" },
          "coverage": "by_category",
          "categories": [{ "id": 14, "name": "Informática e Games" }],
          "resume": "15% OFF - limitado a R$ 40 - em compras a partir de R$ 199",
          "detail": "Válido no app",
          "url": "https://www.mercadolivre.com.br/promo",
          "expiration_date": "2026-12-25T23:59:00.000-03:00"
        },
        {
          "id": 1999,
          "title": "Amazon",
          "code": "EXPIRED10",
          "store": { "slug": "amazon", "name": "Amazon" },
          "coverage": "all_site",
          "categories": [],
          "resume": "10% OFF",
          "detail": "",
          "url": "https://www.amazon.com.br/",
          "expiration_date": "2026-12-10T23:59:00.000-03:00"
        }
      ];
    </script></body></html>`;

    const coupons = parseMelhoresCartoesHtml(html, new Date('2026-12-20T12:00:00.000Z'));
    expect(coupons).toHaveLength(1);
    expect(coupons[0]).toMatchObject({
      storeKey: 'mercadolivre',
      code: 'NATAL15',
      discountType: 'PERCENTAGE',
      discountValue: 15,
      minSpend: 199,
      maxDiscount: 40,
      categories: ['Informática e Games'],
    });
  });

  it('parses active Pelando coupons combining DOM card codes and JSON-LD offer metadata', () => {
    const html = `<!doctype html><html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "Offer",
            "@id": "https://www.pelando.com.br/cupons-de-descontos/magalu#offer-abc-123",
            "name": "Cupom Magazine Luiza R$ 300 OFF em compras acima de R$ 3.000",
            "url": "https://www.pelando.com.br/d/cupom-magalu-300-off",
            "description": "R$ 300 OFF\\nEm compras a partir de R$ 3.000\\nVálido para itens vendidos por Magalu"
          }
        ]
      }
      </script>
    </head><body>
      <article class="card">
        <h2 class="card__title">Cupom Magazine Luiza R$ 300 OFF</h2>
        <div class="card__side">
          <div class="card__code">
            <span class="card__code-text">INFLU300</span>
            <button data-copy-code="INFLU300">Copiar</button>
          </div>
          <a class="card__cta" data-coupon-id="abc-123" data-status="active" data-store-name="Magalu">Pegar cupom</a>
          <a class="card__cta" data-coupon-id="abc-123" data-status="active" data-store-name="Magalu">Pegar cupom</a>
        </div>
      </article>
      <article class="card">
        <div class="card__side">
          <a class="card__cta" data-coupon-id="expired-1" data-status="expired" data-store-name="Magalu">Expirado</a>
        </div>
      </article>
    </body></html>`;

    const coupons = parsePelandoStoreHtml(
      html,
      'magalu',
      'Magalu',
      'https://www.pelando.com.br/cupons-de-descontos/magalu',
    );
    expect(coupons).toHaveLength(1);
    expect(coupons[0]).toMatchObject({
      fingerprint: 'magalu:code:INFLU300',
      code: 'INFLU300',
      source: 'PELANDO',
      sourceUrl: 'https://www.pelando.com.br/d/cupom-magalu-300-off',
      discountType: 'FIXED',
      discountValue: 300,
      minSpend: 3000,
    });
  });

  it('extracts public Amazon BR on-page clip-on coupon badges', () => {
    const html = `
      <div id="promoPriceBlockMessage_feature_div">
        <span class="couponBadgeRegularVpc">Aplicar cupom de R$ 50 de desconto</span>
      </div>
    `;
    expect(extractAmazonOnPageCoupon(html)).toEqual({
      text: 'Aplicar cupom de R$ 50 de desconto',
      discountType: 'FIXED',
      discountValue: 50,
      minSpend: null,
      maxDiscount: null,
    });
  });

  it('ignores coupon-like text inside script/style tags and preserves space across adjacent spans', () => {
    const scriptOnlyHtml = `
      <div id="promoPriceBlockMessage_feature_div">
        <script>const decoy = "Aplicar cupom de R$ 99";</script >
        <style>.couponText::after { content: "Aplicar cupom de 50%"; }</style >
        <span>Sem oferta</span>
      </div>
    `;
    expect(extractAmazonOnPageCoupon(scriptOnlyHtml)).toBeNull();

    const splitSpanHtml = `
      <div id="promoPriceBlockMessage_feature_div">
        <span class="couponText"><span>Aplicar cupom de</span><span>10%</span></span>
      </div>
    `;
    expect(extractAmazonOnPageCoupon(splitSpanHtml)).toEqual({
      text: 'Aplicar cupom de 10%',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      minSpend: null,
      maxDiscount: null,
    });
  });
});
