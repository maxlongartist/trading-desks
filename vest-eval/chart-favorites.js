(() => {
  'use strict';

  const key = 'vest-eval-desk.chart-favorites.v1';
  const intervals = Object.entries({
    1: '1m', 3: '3m', 5: '5m', 15: '15m', 30: '30m', 60: '1h',
    120: '2h', 240: '4h', 360: '6h', 480: '8h', 720: '12h',
    '1D': '1D', '3D': '3D', '1W': '1W', '1M': '1M'
  });
  const defaults = ['1', '5', '15', '60', '240', '1D'];
  let group;
  let rendered = '';
  let pending = false;

  function favorites() {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(saved)) return intervals.filter(([id]) => saved.includes(id)).map(([id]) => id);
    } catch {}
    return defaults;
  }

  function make(doc, tag, text) {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function button(doc, text, action) {
    const node = make(doc, 'button', text);
    node.type = 'button';
    node.addEventListener('click', event => {
      if (event.isTrusted) action();
    });
    return node;
  }

  function edit(doc) {
    if (doc.querySelector('.ved-time-dialog[open]')) return;
    const dialog = make(doc, 'dialog');
    dialog.className = 'ved-time-dialog';
    dialog.setAttribute('aria-label', 'Favorite timeframes');
    const current = favorites();
    const fields = make(doc, 'div');
    const boxes = intervals.map(([id, label]) => {
      const row = make(doc, 'label');
      const input = make(doc, 'input');
      input.type = 'checkbox';
      input.value = id;
      input.checked = current.includes(id);
      row.append(input, doc.createTextNode(label));
      fields.append(row);
      return input;
    });
    const save = button(doc, 'Save favorites', () => {
      try {
        localStorage.setItem(key, JSON.stringify(boxes.filter(box => box.checked).map(box => box.value)));
      } catch {
        status.textContent = 'Browser storage is unavailable.';
        return;
      }
      dialog.close();
    });
    const status = make(doc, 'p');
    status.setAttribute('role', 'status');
    dialog.append(make(doc, 'strong', 'Favorite timeframes'), fields, save,
      button(doc, 'Cancel', () => dialog.close()), status);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    doc.body.append(dialog);
    dialog.showModal();
  }

  function styles(doc) {
    if (doc.getElementById('ved-time-style')) return;
    const css = make(doc, 'style');
    css.id = 'ved-time-style';
    css.textContent = `
      .ved-timeframes { display:inline-flex; flex:none; align-items:center; gap:2px; padding:0 4px; color:var(--tv-color-toolbar-button-text,#465348); }
      .theme-dark .ved-timeframes { color:var(--tv-color-toolbar-button-text,#dbe4dc); }
      .ved-timeframes button,.ved-time-dialog button { color:inherit; border:0; border-radius:4px; background:transparent; padding:4px 5px; cursor:pointer; font:600 12px system-ui,sans-serif; }
      .ved-timeframes button:hover,.ved-time-dialog button:hover { background:#85918640; }
      .ved-timeframes button[aria-pressed="true"] { background:#9bb04445; }
      .ved-time-dialog { position:fixed; inset:0; margin:auto; color:#edf2e8; background:#151d18; border:1px solid #526252; border-radius:8px; padding:14px; font:13px system-ui,sans-serif; }
      .ved-time-dialog::backdrop { background:#0007; }
      .ved-time-dialog div { display:grid; grid-template-columns:repeat(3,1fr); gap:6px 10px; margin:10px 0; }
      .ved-time-dialog label { display:flex; align-items:center; gap:4px; }
      .ved-time-dialog button { border:1px solid #526252; margin-right:5px; }
    `;
    doc.head.append(css);
  }

  function mount() {
    if (document.hidden) return;
    const frame = document.querySelector('#tv-chart-container > iframe');
    let doc;
    let chart;
    try {
      doc = frame?.contentDocument;
      chart = frame?.contentWindow?.tradingViewApi?.activeChart();
    } catch { return; }
    const anchor = doc?.getElementById('header-toolbar-intervals');
    if (!anchor || !chart) return;
    if (group?.ownerDocument !== doc || group.previousElementSibling !== anchor) {
      group?.remove();
      styles(doc);
      group = make(doc, 'div');
      group.className = 'ved-timeframes';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', 'Favorite timeframes');
      anchor.after(group);
      rendered = '';
    }
    const ids = favorites();
    const signature = ids.join(',');
    if (rendered !== signature || !group.childElementCount) {
      rendered = signature;
      group.replaceChildren();
      for (const [id, label] of intervals.filter(([id]) => ids.includes(id))) {
        const node = button(doc, label, async () => {
          if (pending) return;
          pending = true;
          try {
            await frame.contentWindow.tradingViewApi.activeChart().setResolution(id);
          } catch {
            // The native toolbar remains available when the chart is reloading.
          } finally {
            pending = false;
          }
        });
        node.dataset.resolution = id;
        group.append(node);
      }
      const editButton = button(doc, '★', () => edit(doc));
      editButton.setAttribute('aria-label', 'Edit favorite timeframes');
      editButton.title = 'Edit favorite timeframes';
      group.append(editButton);
    }
    const active = chart.resolution();
    for (const node of group.querySelectorAll('[data-resolution]')) {
      const pressed = String(node.dataset.resolution === active);
      if (node.getAttribute('aria-pressed') !== pressed) node.setAttribute('aria-pressed', pressed);
    }
  }

  setInterval(mount, 300);
})();
