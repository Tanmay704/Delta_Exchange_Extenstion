import { describe, expect, it } from 'vitest';
import { actionForKey, isTypingTarget, normalizeKey } from '../src/overlay/keys';
import { detectSymbol } from '../src/overlay/symbol';
import { parseMsg, sanitizeSettingsPatch } from '../src/shared/messages';
import { DEFAULT_KEYS } from '../src/shared/constants';
import { parseBook, parseOrderMessage, parsePositionMessage, parseTradePrice } from '../src/background/stream-parse';
import { parseOrder } from '../src/background/rest';

const ev = (key: string, o: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean; repeat: boolean }> = {}) =>
  ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...o });

describe('keyboard', () => {
  it('maps default keys', () => {
    expect(actionForKey(ev('ArrowUp'), DEFAULT_KEYS)).toBe('buy');
    expect(actionForKey(ev('ArrowDown'), DEFAULT_KEYS)).toBe('sell');
    expect(actionForKey(ev('x'), DEFAULT_KEYS)).toBe('closeLast');
    expect(actionForKey(ev('X', { shiftKey: true }), DEFAULT_KEYS)).toBe('closeFirst');
    expect(actionForKey(ev('C', { shiftKey: true }), DEFAULT_KEYS)).toBeNull();
    expect(actionForKey(ev(' '), DEFAULT_KEYS)).toBe('arm');
    expect(actionForKey(ev('T', { shiftKey: true }), DEFAULT_KEYS)).toBe('manualTrailLatest');
  });
  it('ignores key repeat and modifier combos', () => {
    expect(actionForKey(ev('ArrowUp', { repeat: true }), DEFAULT_KEYS)).toBeNull();
    expect(actionForKey(ev('c', { ctrlKey: true }), DEFAULT_KEYS)).toBeNull();
    expect(actionForKey(ev('c', { metaKey: true }), DEFAULT_KEYS)).toBeNull();
  });
  it('normalizes and detects typing targets', () => {
    expect(normalizeKey(ev('Shift', { shiftKey: true }))).toBeNull();
    expect(isTypingTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV' })).toBe(false);
  });
});

describe('symbol detection', () => {
  it('reads the pair from the URL', () => {
    expect(detectSymbol('/app/futures/trade/BTC/BTCUSD')).toBe('BTCUSD');
    expect(detectSymbol('/app/futures/trade/ETH/ETHUSD/')).toBe('ETHUSD');
    expect(detectSymbol('/app/portfolio')).toBeNull();
    expect(detectSymbol('/app/futures/trade')).toBeNull();
  });
});

describe('message validation', () => {
  it('accepts valid and rejects malformed messages', () => {
    expect(parseMsg({ type: 'ENTER', side: 'buy', at: 5 })).toEqual({ type: 'ENTER', side: 'buy', at: 5 });
    expect(parseMsg({ type: 'ENTER', side: 'hold' })).toBeNull();
    expect(parseMsg({ type: 'NOPE' })).toBeNull();
    expect(parseMsg(null)).toBeNull();
    expect(parseMsg({ type: 'SET_SYMBOL', symbol: 'BTC USD; drop' })).toBeNull();
    expect(parseMsg({ type: 'SAVE_PRESET', preset: { symbol: 'BTCUSD', sl: -1 } })).toBeNull();
    expect(parseMsg({ type: 'EDIT_LEVEL', rowId: 'r', kind: 'sl', direction: 2 })).toBeNull();
  });
  it('sanitizes settings patches', () => {
    const p = sanitizeSettingsPatch({ currency: 'EUR', usdInr: 84, env: 'live', limits: { dailyMaxLoss: -5, maxOpenRows: 3.7 }, evil: 1 });
    expect(p).toEqual({ usdInr: 84, limits: { dailyMaxLoss: 0, maxTotalRisk: 0, maxOpenRows: 3 } });
  });
});

describe('stream parsing', () => {
  it('parses trade price variants', () => {
    expect(parseTradePrice({ price: '100.5' })).toBe(100.5);
    expect(parseTradePrice({ p: 99 })).toBe(99);
    expect(parseTradePrice({ trades: [{ price: '1' }, { price: '2' }] })).toBe(2);
    expect(parseTradePrice({ t: [['3', '1']] })).toBe(3);
    expect(parseTradePrice({ foo: 1 })).toBeNull();
  });
  it('parses the book, orders and positions', () => {
    expect(parseBook({ bp: '68518.0', ap: '68519.0' })).toEqual({ bid: 68518, ask: 68519 });
    const o = parseOrderMessage({ order: { id: 5, state: 'closed', side: 'sell', size: 2, unfilled_size: 0, average_fill_price: '10', client_order_id: 'abc', reduce_only: true } });
    expect(o).toMatchObject({ id: 5, state: 'closed', averageFillPrice: 10, reduceOnly: true, clientOrderId: 'abc' });
    expect(parsePositionMessage({ product_id: 27, size: -3 }, 27, 'BTCUSD')).toBe(-3);
    expect(parsePositionMessage({ product_id: 28, size: 1 }, 27, 'BTCUSD')).toBeNull();
  });
  it('parses REST orders', () => {
    expect(parseOrder({ id: '12', state: 'open', side: 'buy', size: 1, unfilled_size: 1, stop_price: '5' })).toMatchObject({ id: 12, stopPrice: 5, reduceOnly: false });
    expect(parseOrder({ nope: 1 })).toBeNull();
  });
});
