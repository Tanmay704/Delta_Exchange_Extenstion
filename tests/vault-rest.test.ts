import { describe, expect, it, vi } from 'vitest';
import { Vault } from '../src/background/vault';
import { DeltaRest } from '../src/background/rest';
import { ExchangeError, type KV } from '../src/engine/exchange';

const mem = (): KV & { data: Map<string, unknown> } => {
  const data = new Map<string, unknown>();
  return { data, async get<T>(k: string) { return data.get(k) as T | undefined; }, async set(k, v) { data.set(k, v); } };
};

describe('vault', () => {
  it('encrypts at rest and unlocks with the right passphrase only', async () => {
    const persistent = mem(); const session = mem();
    const vault = new Vault(persistent, session);
    await vault.save('demo', { apiKey: 'KEY-123456', apiSecret: 'SECRET-abcdef' }, 'correct horse');
    expect(JSON.stringify([...persistent.data.values()])).not.toContain('SECRET-abcdef');
    await vault.lock();
    expect(await vault.session_get('demo')).toBeNull();
    await expect(vault.unlock('demo', 'wrong passphrase')).rejects.toThrow('Wrong passphrase');
    expect(await vault.unlock('demo', 'correct horse')).toEqual({ apiKey: 'KEY-123456', apiSecret: 'SECRET-abcdef' });
    expect(await vault.session_get('demo')).toEqual({ apiKey: 'KEY-123456', apiSecret: 'SECRET-abcdef' });
  }, 20000);
  it('rejects short passphrases', async () => {
    await expect(new Vault(mem(), mem()).save('demo', { apiKey: 'a', apiSecret: 'b' }, 'short')).rejects.toThrow('at least 8');
  });
});

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers }));
}

describe('DeltaRest', () => {
  const creds = { apiKey: 'k', apiSecret: 's' };
  const make = (f: typeof fetch, c: typeof creds | null = creds) => new DeltaRest({ baseUrl: () => 'https://x.test', credentials: () => c, fetchFn: f, timeoutMs: 200 });

  it('signs requests and sends the documented headers', async () => {
    const f = fakeFetch(200, { success: true, result: { id: 1, state: 'closed', side: 'buy', size: 1, unfilled_size: 0, average_fill_price: '100' } });
    const o = await make(f as unknown as typeof fetch).placeMarket({ productId: 27, side: 'buy', size: 1, clientOrderId: 'c1' });
    expect(o.averageFillPrice).toBe(100);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://x.test/v2/orders');
    const h = init.headers as Record<string, string>;
    expect(h['api-key']).toBe('k');
    expect(h.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(init.body as string)).toMatchObject({ product_id: 27, order_type: 'market_order', client_order_id: 'c1' });
  });
  it('builds a reduce-only stop-market order', async () => {
    const f = fakeFetch(200, { success: true, result: { id: 2, state: 'open', side: 'sell', size: 1, unfilled_size: 1 } });
    await make(f as unknown as typeof fetch).placeStop({ productId: 27, side: 'sell', size: 1, stopPrice: '99.5', clientOrderId: 's1' });
    const body = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toMatchObject({ stop_order_type: 'stop_loss_order', stop_price: '99.5', reduce_only: true, order_type: 'market_order' });
  });
  it('marks refusals as rejected and server errors as unknown', async () => {
    await expect(make(fakeFetch(400, { success: false, error: { code: 'insufficient_margin' } }) as unknown as typeof fetch).placeMarket({ productId: 1, side: 'buy', size: 1, clientOrderId: 'c' }))
      .rejects.toMatchObject({ kind: 'rejected', code: 'insufficient_margin' });
    await expect(make(fakeFetch(503, {}) as unknown as typeof fetch).placeMarket({ productId: 1, side: 'buy', size: 1, clientOrderId: 'c' }))
      .rejects.toMatchObject({ kind: 'unknown' });
  });
  it('treats 429 as not processed and a timeout as unknown', async () => {
    await expect(make(fakeFetch(429, {}, { 'x-rate-limit-reset': '500' }) as unknown as typeof fetch).placeMarket({ productId: 1, side: 'buy', size: 1, clientOrderId: 'c' }))
      .rejects.toMatchObject({ kind: 'rejected', code: 'rate_limited' });
    const hang = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('abort')))));
    await expect(make(hang as unknown as typeof fetch).placeMarket({ productId: 1, side: 'buy', size: 1, clientOrderId: 'c' }))
      .rejects.toMatchObject({ kind: 'unknown' });
  });
  it('refuses to call when locked and returns null for a missing order', async () => {
    await expect(make(fakeFetch(200, {}) as unknown as typeof fetch, null).placeMarket({ productId: 1, side: 'buy', size: 1, clientOrderId: 'c' }))
      .rejects.toBeInstanceOf(ExchangeError);
    expect(await make(fakeFetch(404, { success: false, error: { code: 'order_not_found' } }) as unknown as typeof fetch).getOrderByClientId('zzz')).toBeNull();
  });
  it('never leaks credentials in error text', async () => {
    const f = fakeFetch(401, { success: false, error: { code: 'bad key topsecretvalue' } });
    const r = new DeltaRest({ baseUrl: () => 'https://x.test', credentials: () => ({ apiKey: 'apikey-1234', apiSecret: 'topsecretvalue' }), fetchFn: f as unknown as typeof fetch });
    await expect(r.getPosition(1)).rejects.toThrow(/\[redacted\]/);
  });
});

describe('IP whitelist error', () => {
  it('extracts the client IP from the error response and attaches it to the error', async () => {
    const body = { success: false, error: { code: 'ip_not_whitelisted_for_api_key', context: { client_ip: '106.215.119.56' } } };
    const f = fakeFetch(401, body);
    const r = new DeltaRest({ baseUrl: () => 'https://x.test', credentials: () => ({ apiKey: 'testkey-abc', apiSecret: 'testsecret-xyz' }), fetchFn: f as unknown as typeof fetch });
    let caught: unknown;
    try { await r.placeMarket({ productId: 27, side: 'buy', size: 1, clientOrderId: 'c' }); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(ExchangeError);
    expect((caught as ExchangeError & { clientIp?: string }).clientIp).toBe('106.215.119.56');
    expect((caught as ExchangeError).message).toContain('106.215.119.56');
    expect((caught as ExchangeError).message).toContain('API Keys');
    expect((caught as ExchangeError).message).not.toContain('testkey-abc');
    expect((caught as ExchangeError).message).not.toContain('testsecret-xyz');
  });
  it('still works when the context has no client_ip field', async () => {
    const body = { success: false, error: { code: 'ip_not_whitelisted_for_api_key', context: {} } };
    const f = fakeFetch(401, body);
    const r = new DeltaRest({ baseUrl: () => 'https://x.test', credentials: () => ({ apiKey: 'k', apiSecret: 's' }), fetchFn: f as unknown as typeof fetch });
    await expect(r.placeMarket({ productId: 27, side: 'buy', size: 1, clientOrderId: 'c' })).rejects.toThrow('whitelist');
  });
});
