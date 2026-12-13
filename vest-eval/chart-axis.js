(() => {
  'use strict';

  function readAxis(container) {
    try {
      const frame = container.querySelector(':scope > iframe');
      const chart = frame?.contentWindow?.tradingViewApi?.activeChart();
      const scale = chart?.getPanes()[0]?.getMainSourcePriceScale();
      const mode = scale?.getMode();
      if (mode !== 0 && mode !== 1) return null;
      const plot = frame.contentDocument.querySelector('.chart-gui-wrapper > canvas');
      if (!plot) return null;
      const bounds = plot.getBoundingClientRect();
      const host = container.getBoundingClientRect();
      const frameBox = frame.getBoundingClientRect();
      if (bounds.width < 150 || bounds.height < 100 || !host.width || !host.height) return null;
      const symbol = chart.symbol();
      if (typeof symbol !== 'string' || symbol.length > 100) return null;
      // Sample TradingView's actual mapping, including log and inverted scales.
      const span = bounds.height - 1;
      const prices = Array.from({ length: 17 }, (_, i) => scale.coordinateToPrice(span * i / 16));
      if (!prices.every(price => Number.isFinite(price) && price > 0) || prices[0] === prices[16]) return null;
      const descending = prices[0] > prices[16];
      if (prices.some((price, i) => i && (descending ? price >= prices[i - 1] : price <= prices[i - 1]))) return null;
      return {
        symbol, prices, mode,
        left: frameBox.left + bounds.left - host.left,
        top: frameBox.top + bounds.top - host.top,
        width: bounds.width,
        height: bounds.height
      };
    } catch {
      return null;
    }
  }

  const alertMenus = new WeakSet();
  const fallbackDocuments = new WeakSet();
  let fallbackButton;
  function emitAlert(symbol, price) {
    fallbackButton?.remove();
    document.dispatchEvent(new CustomEvent('ved-chart-alert', { detail: JSON.stringify({ symbol, price }) }));
  }

  const chartAlert = document.createElement('button');
  chartAlert.type = 'button';
  chartAlert.className = 'ved-button ved-chart-alert-picker';
  chartAlert.textContent = '+ Price alert';
  chartAlert.setAttribute('aria-pressed', 'false');
  let pickingOn;
  function setPicker(doc) {
    pickingOn?.documentElement.removeAttribute('data-ved-alert-picking');
    pickingOn = doc;
    pickingOn?.documentElement.setAttribute('data-ved-alert-picking', '');
    chartAlert.textContent = pickingOn ? 'Click a price · Cancel' : '+ Price alert';
    chartAlert.setAttribute('aria-pressed', String(Boolean(pickingOn)));
  }
  chartAlert.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const frame = chartAlert.parentElement?.querySelector(':scope > iframe');
    setPicker(pickingOn ? null : frame?.contentDocument);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && pickingOn) setPicker(null);
  }, true);

  function bindAlertFallback(frame) {
    const doc = frame?.contentDocument;
    if (!doc || fallbackDocuments.has(doc)) return;
    fallbackDocuments.add(doc);
    const style = doc.createElement('style');
    style.textContent = '[data-ved-alert-picking] .chart-gui-wrapper, [data-ved-alert-picking] .chart-gui-wrapper * { cursor: crosshair !important; }';
    (doc.head ?? doc.documentElement)?.append(style);
    doc.addEventListener('keydown', event => {
      if (event.key === 'Escape' && pickingOn === doc) setPicker(null);
    }, true);
    doc.addEventListener('click', event => {
      if (pickingOn === doc && event.button === 0) offerAlert(event, true);
    }, true);
    doc.addEventListener('pointerdown', event => {
      if (pickingOn !== doc || event.button !== 0 || !event.target?.closest?.('.chart-gui-wrapper')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      offerAlert(event, true);
    }, true);
    doc.addEventListener('pointerdown', () => fallbackButton?.remove(), true);
    let pending;
    function offerAlert(event, direct = false) {
      if (!event.isTrusted || !event.target?.closest?.('.chart-gui-wrapper')) return;
      try {
        const api = frame.contentWindow.tradingViewApi;
        const chart = api?.activeChart();
        const scale = chart?.getPanes()[0]?.getMainSourcePriceScale();
        const plot = doc.querySelector('.chart-gui-wrapper > canvas');
        const plotBox = plot?.getBoundingClientRect();
        if (!plotBox || ![0, 1].includes(scale?.getMode())) return;
        const y = event.clientY - plotBox.top;
        if (y < 0 || y >= plotBox.height) return;
        const price = scale.coordinateToPrice(y);
        const symbol = chart.symbol();
        if (!Number.isFinite(price) || price <= 0 || typeof symbol !== 'string') return;
        if (direct) {
          event.preventDefault();
          event.stopImmediatePropagation();
          setPicker(null);
          if (typeof document.activeElement?.blur === 'function') document.activeElement.blur();
          emitAlert(symbol, price);
          return;
        }
        clearTimeout(pending);
        pending = setTimeout(() => {
          if (!frame.isConnected || doc.body.innerText.includes('Set price alert') ||
              chart.symbol() !== symbol) return;
          const button = document.createElement('button');
          const box = frame.getBoundingClientRect();
          button.type = 'button';
          button.className = 'ved-button ved-chart-alert-fallback';
          button.textContent = 'Set price alert';
          button.style.left = Math.max(4, Math.min(innerWidth - 150, box.left + event.clientX)) + 'px';
          button.style.top = Math.max(4, Math.min(innerHeight - 40, box.top + event.clientY - 34)) + 'px';
          button.addEventListener('click', click => {
            if (click.isTrusted) emitAlert(symbol, price);
          });
          fallbackButton?.remove();
          fallbackButton = button;
          document.body.append(button);
          setTimeout(() => button.remove(), 8000);
        }, 180);
      } catch {}
    }
    doc.addEventListener('contextmenu', event => offerAlert(event), true);
    doc.addEventListener('pointerdown', event => {
      if (event.button === 2 || (event.button === 0 && event.ctrlKey)) offerAlert(event);
    }, true);
  }
  document.addEventListener('pointerdown', event => {
    if (pickingOn && event.target !== chartAlert) setPicker(null);
    if (fallbackButton && !fallbackButton.contains(event.target)) fallbackButton.remove();
  }, true);
  function bindAlertPicker(container) {
    try {
      const frame = container?.querySelector(':scope > iframe');
      if (pickingOn && frame?.contentDocument !== pickingOn) setPicker(null);
      bindAlertFallback(frame);
      if (frame?.contentDocument && chartAlert.parentElement !== container) container.append(chartAlert);
      const api = frame?.contentWindow?.tradingViewApi;
      if (typeof api?.onContextMenu !== 'function' || alertMenus.has(api)) return;
      api.onContextMenu((_time, price) => {
        const chart = api.activeChart();
        const mode = chart?.getPanes()[0]?.getMainSourcePriceScale()?.getMode();
        const symbol = chart?.symbol();
        if (![0, 1].includes(mode) || typeof symbol !== 'string' || !Number.isFinite(price) || price <= 0) return [];
        return [{
          position: 'top',
          text: 'Set price alert',
          click: () => emitAlert(symbol, price)
        }];
      });
      alertMenus.add(api);
    } catch {}
  }

  setInterval(() => {
    if (document.hidden) return;
    const container = document.getElementById('tv-chart-container');
    bindAlertPicker(container);
    const overlay = container?.querySelector(':scope > .ved-chart-heatmap');
    if (!overlay) return;
    const axis = readAxis(container);
    if (!axis) {
      overlay.removeAttribute('data-ved-axis');
      return;
    }
    const next = JSON.stringify(axis);
    if (overlay.dataset.vedAxis !== next) overlay.dataset.vedAxis = next;
  }, 100);
})();
