import { describe, expect, it, vi } from 'vitest';
import {
  fetchWithSsrfRedirects,
  readBoundedJson,
  type DnsLookupFn,
} from '../lib/http-safe.js';
import { hasNegativePosition } from '../services/weighted-average-calculator.js';

const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

describe('fetchWithSsrfRedirects', () => {
  it('follows redirects, cancels 3xx bodies, and returns the final response', async () => {
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const redirectBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('redirecting'));
        controller.close();
      },
      cancel: cancelSpy,
    });

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(redirectBody, {
          status: 302,
          headers: { location: '/final' },
        }),
      )
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const result = await fetchWithSsrfRedirects(
      'https://example.com/start',
      { method: 'GET' },
      { fetchFn, dnsLookup: publicDns, maxRedirects: 3 },
    );

    expect(result.url.toString()).toBe('https://example.com/final');
    expect(result.response.status).toBe(200);
    expect(await result.response.text()).toBe('ok');
    expect(cancelSpy).toHaveBeenCalledOnce();
  });

  it('throws when redirect hops exceed maxRedirects', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        new Response(null, { status: 302, headers: { location: '/loop' } }),
      ),
    );

    await expect(
      fetchWithSsrfRedirects(
        'https://example.com/loop',
        { method: 'GET' },
        { fetchFn, dnsLookup: publicDns, maxRedirects: 1, tooManyRedirectsMessage: 'too many' },
      ),
    ).rejects.toThrow('too many');
  });

  it('re-validates redirect target via validateUrl', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'https://evil.example.org/x' } }),
    );

    await expect(
      fetchWithSsrfRedirects(
        'https://example.com/start',
        { method: 'GET' },
        {
          fetchFn,
          dnsLookup: publicDns,
          validateUrl: (raw) => {
            const parsed = new URL(raw);
            if (parsed.hostname !== 'example.com') {
              throw new Error('blocked host');
            }
            return parsed;
          },
        },
      ),
    ).rejects.toThrow('blocked host');
  });
});

describe('readBoundedJson', () => {
  it('parses valid JSON within the byte limit', async () => {
    const response = new Response(JSON.stringify({ ok: true, count: 3 }), { status: 200 });
    const parsed = await readBoundedJson<{ ok: boolean; count: number }>(response, 1024);
    expect(parsed).toEqual({ ok: true, count: 3 });
  });

  it('rejects truncated JSON when body exceeds maxBytes', async () => {
    const response = new Response(JSON.stringify({ payload: 'x'.repeat(200) }), { status: 200 });
    await expect(readBoundedJson(response, 20)).rejects.toThrow();
  });
});

describe('hasNegativePosition', () => {
  it('absorbs IEEE-754 drift when position balances to zero', () => {
    expect(
      hasNegativePosition([
        { type: 'BUY', quantity: 0.1, price: 10 },
        { type: 'BUY', quantity: 0.2, price: 10 },
        { type: 'SELL', quantity: 0.3, price: 12 },
      ]),
    ).toBe(false);
  });

  it('detects a SELL exceeding available quantity after a SPLIT', () => {
    expect(
      hasNegativePosition([
        { type: 'BUY', quantity: 10, price: 20 },
        { type: 'SPLIT', quantity: 2, price: 0 },
        { type: 'SELL', quantity: 21, price: 10 },
      ]),
    ).toBe(true);
  });
});
