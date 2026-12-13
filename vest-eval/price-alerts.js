(() => {
  const priceField = '[data-testid="market-info"] [data-testid="market-midPrice"]';
  const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: 12 });
  let market, priceNode, readyAt = 0, nextList = 0, alerts = [], busy = false, dialog;
  let refreshDialog;
  let monitored = [];
  let speakAlerts = false;
  void chrome.storage.local.get('vedSpeakAlerts').then(data => { speakAlerts = data.vedSpeakAlerts === true; }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.vedSpeakAlerts) speakAlerts = changes.vedSpeakAlerts.newValue === true;
  });

  function speak(text) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  }

  function element(tag, label) {
    const node = document.createElement(tag);
    if (label) node.textContent = label;
    return node;
  }

  function button(label, action) {
    const node = element('button', label);
    node.type = 'button';
    node.className = 'ved-button';
    node.addEventListener('click', event => { if (event.isTrusted) action(); });
    return node;
  }

  function currentMarket() {
    return /^\/trade\/([A-Z0-9][A-Z0-9-]{0,49})(?:\/|$)/i.exec(location.pathname)?.[1]?.toUpperCase();
  }

  function currentPrice(node) {
    const raw = node?.textContent.trim();
    if (!/^\$?\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw ?? '')) return null;
    const value = Number(raw.replace(/[$,\s]/g, ''));
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  function toast(alert) {
    const notice = element('div', alert.market + ' · ' + alert.message);
    notice.className = 'ved-price-toast';
    notice.setAttribute('role', 'alert');
    document.body.append(notice);
    setTimeout(() => notice.remove(), 10000);
  }

  async function send(type, payload) {
    return chrome.runtime.sendMessage({ type, ...payload });
  }

  function apply(result) {
    if (result?.alerts) alerts = result.alerts;
    if (result?.monitored) monitored = result.monitored;
    for (const alert of result?.fired ?? []) {
      toast(alert);
      if (speakAlerts) speak(alert.market.replace(/-PERP$/, '') + ' price alert at ' + format.format(alert.firedPrice));
    }
    updateLauncher();
    refreshDialog?.();
  }

  const launcher = button('Price alerts', () => void open());
  function updateLauncher() {
    const count = alerts.filter(alert => alert.market === market && !alert.firedAt).length;
    const label = count ? 'Price alerts (' + count + ')' : 'Price alerts';
    if (launcher.textContent !== label) launcher.textContent = label;
  }

  async function open(chartPrice) {
    const symbol = currentMarket();
    if (!symbol || document.querySelector('.ved-dialog[open]')) return;
    const panel = element('dialog');
    dialog = panel;
    dialog.className = 'ved-dialog ved-price-dialog';
    dialog.setAttribute('aria-label', 'Price alerts');
    panel.addEventListener('close', () => {
      panel.remove();
      if (dialog === panel) {
        dialog = null;
        refreshDialog = null;
      }
    }, { once: true });
    const form = element('form');
    const target = element('input');
    target.className = 'ved-input';
    target.type = 'number';
    target.step = 'any';
    target.required = true;
    target.setAttribute('aria-label', 'Target price');
    target.placeholder = 'Target price';
    const direction = element('select');
    direction.className = 'ved-input';
    direction.setAttribute('aria-label', 'Alert direction');
    for (const [value, label] of [['above', 'At or above'], ['below', 'At or below']]) {
      const option = element('option', label);
      option.value = value;
      direction.append(option);
    }
    if (Number.isFinite(chartPrice)) {
      target.value = String(Number(chartPrice.toPrecision(8)));
      if (chartPrice < currentPrice(document.querySelector(priceField))) direction.value = 'below';
    }
    const submit = element('button', 'Add alert');
    submit.className = 'ved-button';
    submit.type = 'submit';
    form.append(direction, target, submit);
    const status = element('p');
    status.setAttribute('role', 'status');
    const list = element('ul');
    let signature;
    function renderList() {
      const next = JSON.stringify([alerts, monitored]);
      if (signature === next) return;
      signature = next;
      list.replaceChildren();
      for (const alert of alerts.slice().reverse()) {
        const state = alert.firedAt ? ' · Triggered at ' + format.format(alert.firedPrice) : monitored.includes(alert.market) ? ' · Monitoring' : ' · Waiting for a price feed';
        const item = element('li');
        item.append(element('span', alert.market + ' · ' + alert.direction + ' ' + format.format(alert.target) + state),
          button('Remove', () => void change('ved-price-remove', { id: alert.id })));
        list.append(item);
      }
      if (!alerts.length) list.append(element('li', 'No price alerts yet.'));
    }
    refreshDialog = renderList;
    async function change(type, payload) {
      try {
        const result = await send(type, payload);
        apply(result);
        renderList();
        status.textContent = result?.error ?? '';
        if (type === 'ved-price-add' && !result?.error) {
          target.value = '';
          await tick();
          renderList();
        }
      } catch { status.textContent = 'Reload Vest and try again.'; }
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (event.isTrusted && symbol === currentMarket()) {
        void change('ved-price-add', { direction: direction.value, target: target.valueAsNumber });
      }
    });
    const voice = element('input');
    voice.type = 'checkbox';
    voice.checked = speakAlerts;
    voice.addEventListener('change', () => {
      speakAlerts = voice.checked;
      void chrome.storage.local.set({ vedSpeakAlerts: speakAlerts }).catch(() => {
        status.textContent = 'Could not save the voice preference.';
      });
    });
    const voiceLabel = element('label', ' Speak price alerts');
    voiceLabel.prepend(voice);
    dialog.append(element('h2', symbol + ' price alerts'),
      element('p', 'Keep a Vest tab open for each market. Right-click the chart and choose Set price alert.'),
      form, voiceLabel, button('Test voice', () => speak('Vest Eval Desk price alert')), status, list, button('Done', () => panel.close()));
    document.body.append(dialog);
    dialog.showModal();
    renderList();
    try { apply(await send('ved-price-list')); renderList(); }
    catch { status.textContent = 'Reload Vest and try again.'; }
  }

  async function tick() {
    const symbol = currentMarket();
    const node = document.querySelector(priceField);
    const banner = document.querySelector('.ved-banner:not([hidden])');
    if (symbol && banner && launcher.parentElement !== banner) banner.append(launcher);
    if (!symbol) return;
    if (symbol !== market || node !== priceNode) {
      if (symbol !== market && dialog?.open) dialog.close();
      market = symbol;
      priceNode = node;
      readyAt = Date.now() + 1500;
      nextList = 0;
    }
    if (busy || Date.now() < readyAt) return;
    busy = true;
    try {
      const price = currentPrice(node);
      if (price && alerts.some(alert => alert.market === symbol && !alert.firedAt)) {
        apply(await send('ved-price-sample', { market: symbol, price }));
      } else if (Date.now() >= nextList) {
        nextList = Date.now() + 15000;
        apply(await send('ved-price-list'));
      }
    } catch {} finally { busy = false; }
  }

  document.addEventListener('ved-chart-alert', event => {
    try {
      const { symbol, price } = JSON.parse(event.detail);
      const normalize = value => value?.toUpperCase().split(':').pop()
        .replace(/(?:-USD)?-PERP$/, '').replace(/^NDX$/, 'NQ').replace(/^SPX$/, 'ES');
      if (Number.isFinite(price) && price > 0 && currentMarket() && normalize(symbol) === normalize(currentMarket())) {
        void open(price);
      }
    } catch {}
  });

  void tick();
  setInterval(tick, 1500);
})();
