(() => {
  'use strict';
  const markets = {
    BTC: 'BTC', ETH: 'ETH', SOL: 'SOL', HYPE: 'HYPE',
    'xyz:GOLD': 'Gold', 'xyz:SILVER': 'Silver'
  };
  const aliases = {
    BTC: 'BTC', ETH: 'ETH', SOL: 'SOL', HYPE: 'HYPE',
    GC: 'xyz:GOLD', XAU: 'xyz:GOLD', GOLD: 'xyz:GOLD',
    SI: 'xyz:SILVER', XAG: 'xyz:SILVER', SILVER: 'xyz:SILVER'
  };
  const dollar = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const ranges = [2, 5, 10, 25];
  let rail;
  let launcher;
  let selector;
  let range;
  let chart;
  let state;
  let path = '';
  let market = '';
  let currentMap = null;
  let nextFetch = 0;
  let requestId = 0;
  const overlayPreference = 'ved-chart-heatmap-enabled';
  const maxAge = 15 * 60_000;
  let overlayEnabled = true;
  try { overlayEnabled = sessionStorage.getItem(overlayPreference) !== 'off'; } catch {}
  let overlay;
  let overlayTotal;
  let overlayStatus;
  let overlayMarket = '';
  let overlayMap;
  let overlayError;
  let overlayRequest = 0;
  let nextOverlayFetch = 0;

  function marketFromSymbol(symbol) {
    if (typeof symbol !== 'string') return '';
    const base = symbol.toUpperCase().replace(/^VEST(?: MARKETS)?:/, '').split('-')[0];
    return Object.hasOwn(aliases, base) ? aliases[base] : '';
  }

  function routeMarket() {
    return /^\/trade\//.test(location.pathname) ? marketFromSymbol(location.pathname.split('/')[2]) : '';
  }

  function overlayMessage(message) {
    if (overlayStatus && overlayStatus.textContent !== message) overlayStatus.textContent = message;
  }

  function hideOverlay(message) {
    if (overlay) overlay.hidden = true;
    if (overlayTotal) overlayTotal.hidden = true;
    overlayMessage(message);
  }

  function coordinate(price, axis) {
    const transform = axis.mode === 1 ? Math.log : value => value;
    for (let i = 1; i < axis.prices.length; i++) {
      const start = axis.prices[i - 1];
      const end = axis.prices[i];
      if (price < Math.min(start, end) || price > Math.max(start, end)) continue;
      const fraction = (transform(price) - transform(start)) / (transform(end) - transform(start));
      return (i - 1 + fraction) * (axis.height - 1) / (axis.prices.length - 1);
    }
    return NaN;
  }

  function paintOverlay() {
    if (!overlay || !overlayEnabled || !overlayMarket || overlayMarket !== routeMarket()) return;
    const data = overlayMap;
    if (!data) return hideOverlay(overlayError || 'Chart overlay waiting for LiqFlow data.');
    if (Date.now() - data.at > maxAge) return hideOverlay('Chart snapshot expired. Waiting for fresh data.');
    let axis;
    try { axis = JSON.parse(overlay.dataset.vedAxis); } catch {}
    if (!axis || marketFromSymbol(axis.symbol) !== overlayMarket ||
        ![axis.left, axis.top, axis.width, axis.height].every(Number.isFinite) ||
        axis.width < 150 || axis.height < 100 || axis.width > 10000 || axis.height > 10000 ||
        ![0, 1].includes(axis.mode) || !Array.isArray(axis.prices) || axis.prices.length !== 17 ||
        !axis.prices.every(price => Number.isFinite(price) && price > 0)) {
      return hideOverlay('Chart price scale unavailable. Use a regular or log price axis.');
    }

    const high = Math.max(axis.prices[0], axis.prices[16]);
    const low = Math.min(axis.prices[0], axis.prices[16]);
    const visible = data.levels.filter(row => row.price >= low && row.price <= high && row.long + row.short > 0);
    const total = visible.reduce((sum, row) => sum + row.long + row.short, 0);
    const nearby = visible.sort((a, b) => b.long + b.short - a.long - a.short).slice(0, 100);
    if (!nearby.length) return hideOverlay('No liquidation buckets in the chart’s visible price range.');

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(axis.width * dpr);
    const height = Math.round(axis.height * dpr);
    if (overlay.width !== width) overlay.width = width;
    if (overlay.height !== height) overlay.height = height;
    Object.assign(overlay.style, {
      left: axis.left + 'px', top: axis.top + 'px', width: axis.width + 'px', height: axis.height + 'px'
    });
    const ctx = overlay.getContext('2d');
    if (!ctx) return hideOverlay('Chart overlay unavailable.');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, axis.width, axis.height);
    const peak = nearby[0].long + nearby[0].short;
    const barWidth = Math.min(120, axis.width * 0.24);
    ctx.globalAlpha = 0.82;
    const plotted = nearby.map(bucket => ({ bucket, y: coordinate(bucket.price, axis) }))
      .filter(point => Number.isFinite(point.y));
    for (const { bucket, y } of [...plotted].reverse()) {
      const start = axis.width - 4 - barWidth * (bucket.long + bucket.short) / peak;
      const longWidth = barWidth * bucket.long / peak;
      const shortWidth = barWidth * bucket.short / peak;
      ctx.fillStyle = '#40c9aa';
      ctx.fillRect(start, y - 2, longWidth, 4);
      ctx.fillStyle = '#ed849d';
      ctx.fillRect(start + longWidth, y - 2, shortWidth, 4);
    }
    ctx.globalAlpha = 1;
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'right';
    const labeled = [];
    const right = axis.width - 4;
    for (const { bucket, y } of plotted) {
      if (y < 34 || labeled.some(other => Math.abs(other - y) < 16) ||
          plotted.some(other => other.y < y && other.y > y - 15)) continue;
      const text = money.format(bucket.long + bucket.short);
      const width = Math.min(110, ctx.measureText(text).width + 8);
      ctx.fillStyle = '#152019ed';
      ctx.fillRect(right - width, y - 16, width, 13);
      ctx.fillStyle = '#eff5ef';
      ctx.fillText(text, right - 4, y - 6, width - 8);
      labeled.push(y);
    }
    overlay.hidden = false;
    const summary = 'Visible liq. ' + money.format(total);
    if (overlayTotal.textContent !== summary) overlayTotal.textContent = summary;
    overlayTotal.style.top = axis.top + 7 + 'px';
    overlayTotal.style.right = Math.max(4, overlay.parentElement.clientWidth - axis.left - axis.width + 4) + 'px';
    overlayTotal.hidden = false;
    overlayMessage('On chart · green longs / pink shorts · Hyperliquid prices.');
  }

  async function refreshOverlay() {
    if (!overlay?.isConnected || !overlayEnabled || !overlayMarket || document.hidden ||
        !overlay.parentElement.getClientRects().length) return;
    const id = ++overlayRequest;
    nextOverlayFetch = Date.now() + 60_000;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'ved-heatmap', market: overlayMarket });
      if (id !== overlayRequest) return;
      overlayMap = result?.map ?? null;
      overlayError = result?.error;
      if (overlayMap) nextOverlayFetch = Date.now() + 5 * 60_000;
    } catch {
      if (id !== overlayRequest) return;
      overlayMap = null;
      overlayError = 'Reload Vest to reconnect the chart overlay.';
    }
    paintOverlay();
  }

  const watchAxis = new MutationObserver(paintOverlay);

  function syncOverlay() {
    const market = routeMarket();
    if (overlayMarket !== market) {
      overlayMarket = market;
      overlayMap = null;
      overlayError = '';
      overlayRequest++;
      nextOverlayFetch = 0;
      if (overlay) overlay.hidden = true;
      if (overlayTotal) overlayTotal.hidden = true;
    }
    const container = document.getElementById('tv-chart-container');
    if (!overlayEnabled || !market || !container) {
      watchAxis.disconnect();
      overlay?.remove();
      overlayTotal?.remove();
      overlay = null;
      overlayTotal = null;
      overlayMessage(!overlayEnabled ? 'Chart overlay off.' : market ? 'Waiting for the Vest chart.' : 'Chart overlay is unavailable for this market.');
      return;
    }
    if (overlay?.parentElement !== container) {
      watchAxis.disconnect();
      overlay?.remove();
      overlayTotal?.remove();
      overlay = make('canvas', 'ved-chart-heatmap');
      overlayTotal = make('div', 'ved-chart-total');
      overlayTotal.title = 'Combined long and short liquidation notional within the visible price range';
      overlayTotal.hidden = true;
      overlay.hidden = true;
      overlay.setAttribute('aria-hidden', 'true');
      watchAxis.observe(overlay, { attributes: true, attributeFilter: ['data-ved-axis'] });
      container.append(overlay, overlayTotal);
      paintOverlay();
    }
    if (Date.now() >= nextOverlayFetch) void refreshOverlay();
  }

  function make(tag, className, value) {
    const el = document.createElement(tag);
    el.className = className;
    if (value) el.textContent = value;
    return el;
  }

  function button(label, action) {
    const el = make('button', 'ved-button', label);
    el.type = 'button';
    el.addEventListener('click', event => {
      if (event.isTrusted) action();
    });
    return el;
  }

  function option(select, value, label) {
    const node = make('option', '', label);
    node.value = value;
    select.append(node);
  }

  function showMap() {
    chart.replaceChildren();
    const data = currentMap;
    if (!data) return;
    if (Date.now() - data.at > maxAge) {
      state.textContent = 'Snapshot expired. Waiting for fresh data.';
      return;
    }
    const pct = Number(range.value) / 100;
    const nearby = data.mid
      ? data.levels.filter(row => Math.abs(row.price / data.mid - 1) <= pct)
      : data.levels;
    const longTotal = nearby.reduce((sum, row) => sum + row.long, 0);
    const shortTotal = nearby.reduce((sum, row) => sum + row.short, 0);
    const largest = [...nearby].filter(row => row.long + row.short > 0)
      .sort((a, b) => b.long + b.short - a.long - a.short).slice(0, 14)
      .sort((a, b) => b.price - a.price);
    const age = Math.max(0, Math.floor((Date.now() - data.at) / 60_000));
    state.textContent = (data.mid ? 'HL mid ' + dollar.format(data.mid) : 'HL mid unavailable · all prices') +
      ' · snapshot ' + age + 'm ago';
    chart.append(make('p', 'ved-heatmap-total', 'Range total ' + money.format(longTotal + shortTotal)),
      make('p', 'ved-muted', 'Long ' + money.format(longTotal) + ' · Short ' + money.format(shortTotal)));
    if (!largest.length) {
      chart.append(make('p', 'ved-muted', 'No reported buckets in this range.'));
      return;
    }
    const peak = Math.max(...largest.map(row => row.long + row.short));
    chart.append(make('p', 'ved-muted', 'Largest ' + largest.length + ' price buckets · Longs / Shorts'));
    for (const bucket of largest) {
      const row = make('div', 'ved-bucket');
      const label = make('span', 'ved-price', dollar.format(bucket.price));
      const bars = make('span', 'ved-bars');
      const longs = make('span', 'ved-long');
      const shorts = make('span', 'ved-short');
      const total = make('span', 'ved-total', money.format(bucket.long + bucket.short));
      longs.style.width = 100 * bucket.long / peak + '%';
      shorts.style.width = 100 * bucket.short / peak + '%';
      row.title = 'Longs ' + dollar.format(bucket.long) + ' · Shorts ' + dollar.format(bucket.short);
      row.tabIndex = 0;
      row.setAttribute('aria-label', label.textContent + ' · ' + row.title);
      bars.append(longs, shorts);
      row.append(label, bars, total);
      chart.append(row);
    }
  }

  async function refresh() {
    if (!rail?.isConnected || rail.hidden || document.hidden || !market) return;
    const id = ++requestId;
    nextFetch = Date.now() + 60_000;
    if (!currentMap) state.textContent = 'Loading ' + market + '…';
    try {
      const result = await chrome.runtime.sendMessage({ type: 'ved-heatmap', market });
      if (id !== requestId) return;
      currentMap = result?.map ?? null;
      if (currentMap) {
        nextFetch = Date.now() + 5 * 60_000;
        showMap();
      } else {
        chart.replaceChildren();
        state.textContent = result?.error ?? 'LiqFlow request failed';
      }
    } catch {
      if (id === requestId) {
        currentMap = null;
        chart.replaceChildren();
        state.textContent = 'Extension connection lost. Reload Vest to reconnect.';
      }
    }
  }

  function setMarket(value) {
    market = value;
    requestId++;
    nextFetch = 0;
    selector.value = value;
    currentMap = null;
    chart.replaceChildren();
    state.textContent = value ? value + ' · Hyperliquid' : 'Select a Hyperliquid market to view its liquidation levels.';
    void refresh();
  }

  function riskPanel() {
    const panel = make('details', 'ved-settings');
    panel.append(make('summary', '', 'Stop-based size calculator'));
    const inputs = ['Loss budget ($)', 'Stop distance (%)', 'Costs + slippage buffer (%)'].map((label, index) => {
      const wrapper = make('label', '', label);
      const input = make('input', 'ved-input');
      input.type = 'number';
      input.min = '0';
      input.step = 'any';
      if (index === 2) input.placeholder = 'Optional';
      wrapper.append(input);
      panel.append(wrapper);
      return input;
    });
    const output = make('p', 'ved-muted', 'Enter a loss budget and stop distance.');
    output.setAttribute('aria-live', 'polite');
    panel.append(output, make('p', 'ved-muted', 'Use room above your tighter Vest loss floor, after allowing for open positions and working orders. Stop fills can exceed the estimate.'));
    panel.addEventListener('input', () => {
      const [budget, stop, costs] = inputs.map(input => Number(input.value));
      const size = 100 * budget / (stop + costs);
      output.textContent = budget > 0 && stop > 0 && costs >= 0 && Number.isFinite(size)
        ? 'Estimated max notional ' + dollar.format(size)
        : 'Enter a positive budget and stop distance.';
    });
    return panel;
  }

  function buildRail() {
    rail = make('aside', 'ved-rail');
    rail.hidden = true;
    rail.setAttribute('aria-label', 'Vest Eval Desk market context');
    const header = make('div', 'ved-rail-header');
    header.append(make('div', '', 'Liquidation heatmap'), button('Close', () => setOpen(false)));
    const controls = make('div', 'ved-controls');
    selector = make('select', 'ved-input');
    selector.setAttribute('aria-label', 'Hyperliquid market');
    option(selector, '', 'Select market');
    for (const [key, label] of Object.entries(markets)) option(selector, key, label);
    selector.addEventListener('change', () => setMarket(selector.value));
    range = make('select', 'ved-input');
    range.setAttribute('aria-label', 'Range around Hyperliquid mid');
    for (const pct of ranges) option(range, String(pct), '±' + pct + '%');
    range.value = '5';
    range.addEventListener('change', showMap);
    controls.append(selector, range);

    state = make('p', 'ved-muted');
    state.setAttribute('role', 'status');
    chart = make('div', 'ved-chart');
    const settings = make('div', 'ved-settings');
    const keyHint = make('p', 'ved-muted', 'You can also open Vest Eval Desk from the browser’s Extensions menu.');
    const keyButton = button('Manage LiqFlow data key', async () => {
      keyButton.disabled = true;
      try {
        const reply = await chrome.runtime.sendMessage({ type: 'ved-open-settings' });
        if (!reply?.opened) keyHint.textContent = reply?.error ?? 'Open Vest Eval Desk from the browser’s Extensions menu.';
      } catch {
        keyHint.textContent = 'Reload Vest to reconnect, or open Vest Eval Desk from the browser’s Extensions menu.';
      } finally {
        keyButton.disabled = false;
      }
    });
    const overlayControl = make('label', 'ved-overlay-control');
    const overlayToggle = make('input', '');
    overlayToggle.type = 'checkbox';
    overlayToggle.checked = overlayEnabled;
    overlayToggle.addEventListener('change', () => {
      overlayEnabled = overlayToggle.checked;
      try { sessionStorage.setItem(overlayPreference, overlayEnabled ? 'on' : 'off'); } catch {}
      syncOverlay();
    });
    overlayControl.append(overlayToggle, document.createTextNode('Show liquidation levels on chart'));
    overlayStatus = make('p', 'ved-muted');
    overlayStatus.setAttribute('role', 'status');
    settings.append(overlayControl, overlayStatus, keyButton, keyHint);
    rail.append(header, make('p', 'ved-muted', 'Hyperliquid via LiqFlow · Venue prices can differ from Vest.'), controls, state, chart, settings, riskPanel());
  }

  function setOpen(open) {
    rail.hidden = !open;
    launcher?.setAttribute('aria-expanded', String(open));
    if (open) {
      nextFetch = 0;
      void refresh();
      rail.querySelector('select')?.focus();
    } else {
      requestId++;
      launcher?.focus();
    }
  }

  function mount() {
    const banner = document.querySelector('.ved-banner:not([hidden])');
    if (!/^\/trade(?:\/|$)/.test(location.pathname) || !banner) {
      if (rail && !rail.hidden) {
        rail.hidden = true;
        requestId++;
      }
      syncOverlay();
      return;
    }
    if (!rail) buildRail();
    syncOverlay();
    if (!launcher) launcher = button('Heatmap & sizing', () => setOpen(rail.hidden));
    if (launcher.parentElement !== banner) {
      banner.append(launcher);
      launcher.setAttribute('aria-expanded', String(!rail.hidden));
    }
    const health = document.getElementById('account-health');
    const rightColumn = health?.parentElement;
    const dock = rightColumn && rightColumn.querySelector('[data-testid="order-form"]') ? rightColumn : null;
    if (dock) {
      if (rail.previousElementSibling !== dock) dock.after(rail);
    } else if (rail.parentElement !== document.body) document.body.append(rail);
    rail.classList.toggle('ved-floating', !dock);
    if (path !== location.pathname) {
      path = location.pathname;
      setMarket(routeMarket());
    }
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'ved-data-key-updated') return;
    overlayMap = null;
    overlayError = '';
    overlayRequest++;
    nextOverlayFetch = 0;
    paintOverlay();
    syncOverlay();
    if (rail) setMarket(market);
  });
  setInterval(mount, 300);
  setInterval(() => {
    if (overlayMap && Date.now() - overlayMap.at > maxAge) paintOverlay();
    if (!rail?.isConnected || rail.hidden || document.hidden) return;
    if (Date.now() >= nextFetch) void refresh();
    else if (currentMap && Date.now() - currentMap.at > maxAge && chart.childElementCount) showMap();
  }, 5_000);
})();
