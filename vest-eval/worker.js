import { MARKETS, REFRESH_MS, MAX_AGE_MS, parseSnapshot } from './liquidation.js';
import { handlePriceAlert } from './price-alerts-worker.js';
import { CALENDAR_REFRESH_MS, CALENDAR_MAX_AGE_MS, biquoteCalendarUrl, calendarApiUrl, parseBiquoteCalendar, parseCalendarApi } from './economic-calendar.js';

const cache = new Map();
const dataKeyName = 'liqflowDataKey';
const restrictStorage = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const calendarCacheKey = 'vedUsCalendarSnapshot';
const calendarKeyName = 'vedTradingEconomicsKey';
let calendarRequest;

async function request(url, init) {
  return fetch(url, { ...init, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12_000) });
}

async function fetchCalendar(url, parser, key) {
  const response = await request(url, { cache: 'no-cache', ...(key && { headers: { Authorization: key } }) });
  if (!response.ok) throw new Error('Calendar request failed');
  return parser(await response.json());
}

async function readCalendar() {
  const settings = await chrome.storage.local.get([calendarCacheKey, calendarKeyName]);
  const stored = settings[calendarCacheKey];
  const key = settings[calendarKeyName];
  if (stored?.provider && Date.now() < stored.retryAt) return calendarResult(stored);

  let events;
  let provider = 'Biquote';
  if (key) {
    try {
      events = await fetchCalendar(calendarApiUrl(), parseCalendarApi, key);
      provider = 'Trading Economics';
    } catch {
      // Use the public Biquote endpoint when the configured provider is unavailable.
    }
  }
  let snapshot;
  try {
    events ??= await fetchCalendar(biquoteCalendarUrl(), parseBiquoteCalendar);
    const fetchedAt = Date.now();
    snapshot = { events, provider, fetchedAt, retryAt: fetchedAt + CALENDAR_REFRESH_MS };
  } catch {
    snapshot = { ...stored, stale: true, retryAt: Date.now() + 5 * 60_000 };
  }
  if ((await chrome.storage.local.get(calendarKeyName))[calendarKeyName] !== key) return {};
  await chrome.storage.local.set({ [calendarCacheKey]: snapshot });
  return calendarResult(snapshot);
}

function calendarResult(snapshot) {
  if (!snapshot.provider || !snapshot.events || Date.now() - snapshot.fetchedAt > CALENDAR_MAX_AGE_MS) {
    return { error: 'Economic calendar unavailable' };
  }
  return { events: snapshot.events, provider: snapshot.provider, fetchedAt: snapshot.fetchedAt, stale: Boolean(snapshot.stale) };
}

async function fetchMap(market, key) {
  const headers = { 'X-API-Key': key };
  const url = 'https://node.liqflow.app/api/coin/' + encodeURIComponent(market) + '/liq-levels';
  const dex = market.startsWith('xyz:') ? 'xyz' : '';
  const [mapResult, midResult] = await Promise.allSettled([
    request(url, { headers }).then(async response => {
      if (response.status === 401 || response.status === 403) throw new Error('LiqFlow rejected the data key');
      if (response.status === 429) throw new Error('LiqFlow rate limit reached');
      if (!response.ok) throw new Error('LiqFlow request failed (' + response.status + ')');
      return parseSnapshot(await response.json(), market);
    }),
    request('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'allMids', ...(dex && { dex }) })
    }).then(async response => {
      if (!response.ok) return null;
      const price = Number((await response.json())[market]);
      return Number.isFinite(price) && price > 0 ? price : null;
    })
  ]);
  if (mapResult.status === 'rejected') throw mapResult.reason;
  return { ...mapResult.value, mid: midResult.status === 'fulfilled' ? midResult.value : null };
}

async function openSettings(windowId) {
  try {
    await chrome.action.openPopup({ windowId });
  } catch {
    await chrome.runtime.openOptionsPage();
  }
  return { opened: true };
}

async function notifyKeyChange(type = 'ved-data-key-updated') {
  // Tabs can receive messages only through this extension's own content scripts.
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.filter(tab => tab.id !== undefined)
    .map(tab => chrome.tabs.sendMessage(tab.id, { type }, { frameId: 0 })));
}

async function handle(message) {
  await restrictStorage;
  if (message.type === 'ved-us-calendar') {
    calendarRequest ??= readCalendar().finally(() => { calendarRequest = null; });
    return calendarRequest;
  }
  if (message.type === 'ved-calendar-key-status') {
    return { saved: Boolean((await chrome.storage.local.get(calendarKeyName))[calendarKeyName]) };
  }
  if (message.type === 'ved-calendar-key') {
    const key = typeof message.value === 'string' ? message.value.trim() : '';
    if (key.length > 256 || /[^\x21-\x7e]/.test(key) || /^(0x)?[a-f0-9]{64}$/i.test(key)) {
      return { error: 'Enter a Trading Economics API key.' };
    }
    if (calendarRequest) await calendarRequest;
    await chrome.storage.local.set({ [calendarKeyName]: key, [calendarCacheKey]: null });
    void notifyKeyChange('ved-calendar-key-updated').catch(() => {});
    return { saved: Boolean(key) };
  }
  if (message.type === 'ved-key') {
    const key = typeof message.value === 'string' ? message.value.trim() : '';
    if (key.length > 256 || /[^\x21-\x7e]/.test(key) || /^(0x)?[a-f0-9]{64}$/i.test(key)) {
      return { error: 'Enter a LiqFlow data key. Wallet keys are rejected.' };
    }
    if (key) await chrome.storage.local.set({ [dataKeyName]: key });
    else await chrome.storage.local.remove(dataKeyName);
    cache.clear();
    void notifyKeyChange().catch(() => {});
    return { saved: Boolean(key) };
  }
  if (message.type === 'ved-key-status') {
    const stored = await chrome.storage.local.get(dataKeyName);
    return { saved: Boolean(stored[dataKeyName]) };
  }
  if (message.type !== 'ved-heatmap' || !MARKETS.includes(message.market)) return { error: 'Unsupported market' };
  const { market } = message;
  const stored = await chrome.storage.local.get(dataKeyName);
  const key = stored[dataKeyName];
  if (!key) return { error: 'Add a LiqFlow data key to load the map' };
  let entry = cache.get(market);
  if (!entry || Date.now() >= entry.until) {
    entry = { until: Infinity };
    entry.result = fetchMap(market, key).then(map => {
      entry.until = Date.now() + REFRESH_MS;
      return { map };
    }).catch(error => {
      entry.until = Date.now() + 60_000;
      return { error: error instanceof TypeError ? 'LiqFlow is unreachable' : error.message };
    });
    cache.set(market, entry);
  }
  const result = await entry.result;
  if (cache.get(market) !== entry) return { error: 'Data settings changed. Reopen the map.' };
  if (result.map && Date.now() - result.map.at > MAX_AGE_MS) return { error: 'LiqFlow snapshot is stale' };
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (['ved-price-list', 'ved-price-add', 'ved-price-remove', 'ved-price-sample'].includes(message?.type)) {
    const result = handlePriceAlert(message, sender);
    if (!result) return false;
    result.then(reply, () => reply({ error: 'Unable to update price alerts.' }));
    return true;
  }
  const fromSettings = sender.url === chrome.runtime.getURL('data-key.html');
  const fromVest = sender.url?.startsWith('https://next.vestmarkets.com/');
  if (fromVest && message?.type === 'ved-open-settings' && sender.tab?.windowId !== undefined) {
    openSettings(sender.tab.windowId).then(reply, () => reply({ error: 'Open Vest Eval Desk from the browser’s Extensions menu.' }));
    return true;
  }
  if (!((fromSettings && ['ved-key', 'ved-key-status', 'ved-calendar-key', 'ved-calendar-key-status'].includes(message?.type)) ||
        (fromVest && (message?.type === 'ved-heatmap' ||
          (sender.frameId === 0 && message?.type === 'ved-us-calendar'))))) return false;
  handle(message).then(reply, () => reply({ error: 'Unable to load data. Try again.' }));
  return true;
});
