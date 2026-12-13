"use strict";

const venues = new Map([
  ["https://app.lighter.xyz", "https://mainnet.zklighter.elliot.ai"],
  ["https://robinhoodchain.lighter.xyz", "https://api.rh.lighter.xyz"],
]);
const catalogs = new Map();
const books = new Map();

async function get(host, path) {
  const response = await fetch(host + "/api/v1/" + path, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error("Market data unavailable");
  const body = await response.json();
  if (body.code !== 200) throw new Error("Market data unavailable");
  return body;
}

function cached(store, key, lifetime, load) {
  const now = Date.now();
  const previous = store.get(key);
  if (previous && now - previous.at < lifetime) return previous.data;
  const data = load().catch(error => {
    if (store.get(key)?.data === data) store.delete(key);
    throw error;
  });
  store.set(key, {at: now, data});
  return data;
}

async function snapshot(host, symbols) {
  const catalog = await cached(catalogs, host, 30000, () => get(host, "orderBookDetails"));
  const markets = symbols.map(symbol => catalog.order_book_details.filter(market =>
    market.symbol === symbol && market.market_type === "perp" &&
    market.status === "active" && !market.is_frozen));
  return await Promise.all(markets.filter(group => group.length === 1).map(async ([market]) => {
    try {
      const book = await cached(books, host + ":" + market.market_id, 2000, () =>
        get(host, "orderBookOrders?market_id=" + Number(market.market_id) + "&limit=50"));
      const levels = side => book[side].map(order =>
        [order.price, order.remaining_base_amount]);
      return {
        symbol: market.symbol, decimals: market.price_decimals,
        taker: market.taker_fee, maker: market.maker_fee,
        bids: levels("bids"), asks: levels("asks"),
      };
    } catch {
      return null;
    }
  }));
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "lighter-market-snapshot" || !sender.url) return false;
  const url = new URL(sender.url);
  const host = venues.get(url.origin);
  if (!host || !/^\/trade(?:\/|$)/.test(url.pathname) || !Array.isArray(message.symbols) ||
      message.symbols.length > 25 ||
      !message.symbols.every(symbol => typeof symbol === "string" && /^[A-Z0-9./_-]{1,24}$/.test(symbol))) {
    return false;
  }
  snapshot(host, [...new Set(message.symbols)]).then(respond, () => respond(null));
  return true;
});
