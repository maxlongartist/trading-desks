(() => {
  'use strict';

  const hour = 60 * 60_000;
  const timeZone = 'America/New_York';
  const eastern = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
  });
  const utcDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const easternDay = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = reducedMotion.matches;
  let snapshot;
  let nextFetch = 0;
  let lastPaint = '';
  let requestId = 0;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  function button(text, label, onClick) {
    const element = node('button', 'ved-econ-button', text);
    element.type = 'button';
    element.setAttribute('aria-label', label);
    element.addEventListener('click', onClick);
    return element;
  }

  const ticker = node('section', 'ved-econ');
  ticker.setAttribute('aria-label', 'High-impact U.S. economic calendar');
  const heading = node('div', 'ved-econ-heading');
  const source = node('a', 'ved-econ-source', 'US ECON');
  const biquoteSource = 'https://biquote.io/docs/#calendar';
  const tradingEconomicsSource = 'https://tradingeconomics.com/united-states/calendar';
  source.href = biquoteSource;
  source.target = '_blank';
  source.rel = 'noopener noreferrer';
  source.title = 'Source: Biquote';
  const status = node('span', 'ved-econ-status');
  heading.append(source, status);
  const rail = node('div', 'ved-econ-rail');
  rail.tabIndex = 0;
  rail.setAttribute('aria-label', 'Upcoming high-impact U.S. events');
  const controls = node('div', 'ved-econ-controls');
  const settings = button('Settings', 'Manage Trading Economics API key', event => {
    if (event.isTrusted) chrome.runtime.sendMessage({ type: 'ved-open-settings' }).catch(() => {});
  });
  settings.hidden = true;
  function move(direction) {
    const end = rail.scrollWidth - rail.clientWidth;
    if (end <= 1) return;
    const atEnd = direction > 0 ? rail.scrollLeft >= end - 2 : rail.scrollLeft < 2;
    const offset = (rail.firstElementChild?.offsetWidth || 180) + 8;
    rail.scrollTo({ left: atEnd ? (direction > 0 ? 0 : end) : rail.scrollLeft + direction * offset,
      behavior: reducedMotion.matches ? 'instant' : 'smooth' });
  }
  const toggle = button('', '', () => {
    paused = !paused;
    showPlayback();
  });
  function showPlayback() {
    toggle.textContent = paused ? 'Play' : 'Pause';
    toggle.setAttribute('aria-label', paused ? 'Resume automatic calendar scrolling' : 'Pause automatic calendar scrolling');
  }
  showPlayback();
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) paused = true;
    showPlayback();
  });
  controls.append(button('‹', 'Previous economic events', () => move(-1)),
    button('›', 'Next economic events', () => move(1)), toggle);
  ticker.append(heading, rail, controls, settings);

  function paint() {
    const now = Date.now();
    const data = snapshot && now - snapshot.fetchedAt <= 6 * hour ? snapshot : null;
    const today = easternDay.format(now);
    const through = easternDay.format(now + 7 * 24 * hour);
    const list = (data?.events ?? []).flatMap(event => {
      if (event.at === null) {
        if (event.day < today || event.day > through) return [];
        return [{ ...event, soon: event.day <= easternDay.format(now + 48 * hour), time: utcDay.format(Date.parse(event.day)) + ' · Time TBD' }];
      }
      if (event.at < now || event.at > now + 7 * 24 * hour) return [];
      return [{ ...event, soon: event.at - now <= 48 * hour, time: eastern.format(event.at) }];
    }).sort((a, b) => (a.at ?? Date.parse(a.day)) - (b.at ?? Date.parse(b.day)));
    const count = list.filter(event => event.soon).length;
    const message = !snapshot ? 'Loading schedule…' : !data ? snapshot.error ?? 'Calendar unavailable' :
      !list.length ? 'No upcoming events returned' : '';
    const provider = data?.provider;
    const timing = count ? count + (list.some(event => event.soon && event.at === null) ? ' due soon' : ' within 48h') : 'High impact · ET';
    const detail = provider ? provider + ' · ' + (data.stale ? 'Saved schedule' : timing) : timing;
    source.href = provider === 'Trading Economics' ? tradingEconomicsSource : biquoteSource;
    source.title = provider ? 'Source: ' + provider : 'Biquote calendar documentation';
    status.title = provider ? provider + ' · fetched ' + eastern.format(data.fetchedAt) : '';
    const signature = JSON.stringify([list, detail, message]);
    if (signature === lastPaint) return;
    lastPaint = signature;
    const oldScroll = rail.scrollLeft;
    status.textContent = detail;
    status.classList.toggle('ved-econ-warning', count > 0);
    rail.replaceChildren();
    if (message) rail.append(node('span', 'ved-econ-empty', message));
    for (const event of list) {
      const item = node('a', 'ved-econ-event' + (event.soon ? ' ved-econ-soon' : ''));
      item.href = event.url;
      item.target = '_blank';
      item.rel = 'noopener noreferrer';
      item.append(node('strong', '', event.name), node('span', '',
        event.time + (event.soon ? (event.at === null ? ' · Due soon' : ' · ≤48h') : '')));
      rail.append(item);
    }
    rail.scrollLeft = oldScroll;
    controls.hidden = list.length < 2;
    settings.hidden = !snapshot || Boolean(data);
  }

  async function refresh() {
    const id = ++requestId;
    nextFetch = Date.now() + 5 * 60_000;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'ved-us-calendar' });
      if (id !== requestId) return;
      if (result?.events) snapshot = result;
      else snapshot = result ?? {};
    } catch {
      if (id !== requestId) return;
      snapshot = snapshot?.events ? { ...snapshot, stale: true } : {};
    }
    paint();
  }

  function mount() {
    const marketInfo = /^\/trade(?:\/|$)/.test(location.pathname) &&
      document.querySelector('[data-testid="market-info"]');
    if (!marketInfo?.parentElement) {
      ticker.remove();
      return;
    }
    if (ticker.nextElementSibling !== marketInfo) marketInfo.before(ticker);
    if (!document.hidden && Date.now() >= nextFetch) void refresh();
    paint();
  }

  mount();
  setInterval(mount, 1_000);
  document.addEventListener('visibilitychange', mount);
  chrome.runtime.onMessage.addListener(message => {
    if (message.type !== 'ved-calendar-key-updated') return;
    snapshot = null;
    nextFetch = 0;
    mount();
  });
  setInterval(() => {
    if (!document.hidden && ticker.isConnected && !paused && !ticker.matches(':hover, :focus-within')) move(1);
  }, 6_000);
})();
