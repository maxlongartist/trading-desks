export const MARKETS = ['BTC', 'ETH', 'SOL', 'HYPE', 'xyz:GOLD', 'xyz:SILVER'];
export const REFRESH_MS = 5 * 60_000;
export const MAX_AGE_MS = 15 * 60_000;

export function parseSnapshot(raw, market, now = Date.now()) {
  const at = typeof raw?.snapshot_time === 'string' ? Date.parse(raw.snapshot_time) : NaN;
  if (!Number.isFinite(at) || at > now + 5_000 || now - at > MAX_AGE_MS) {
    throw new Error('LiqFlow snapshot is missing, stale, or future-dated');
  }
  if ((raw.coin !== undefined && raw.coin !== market) || !Array.isArray(raw.levels) || raw.levels.length > 10_000) {
    throw new Error('LiqFlow returned an unexpected market or bucket format');
  }
  const levels = new Map();
  for (const row of raw.levels) {
    const price = row?.liq_price;
    if (!Number.isFinite(price) || price <= 0 ||
        (!Object.hasOwn(row, 'long_notional') && !Object.hasOwn(row, 'short_notional'))) {
      throw new Error('LiqFlow returned an invalid price bucket');
    }
    const long = row.long_notional === undefined ? 0 : row.long_notional;
    const short = row.short_notional === undefined ? 0 : row.short_notional;
    const previous = levels.get(price) ?? { price, long: 0, short: 0 };
    if (![long, short, previous.long + long, previous.short + short].every(n => Number.isFinite(n) && n >= 0 && n <= 1e15)) {
      throw new Error('LiqFlow returned invalid liquidation notionals');
    }
    levels.set(price, { price, long: previous.long + long, short: previous.short + short });
  }
  return { at, levels: [...levels.values()].sort((a, b) => b.price - a.price) };
}
