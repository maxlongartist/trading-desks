(() => {
  "use strict";

  const settings = {breakeven: false, trailing: false, activation: 0.5, distance: 1};
  const managed = new Map();
  const peaks = new Map();
  const untouched = new Map();
  let panel;
  let busy = false;
  let lastInput = 0;
  let account = null;
  let pending = null;
  let releaseTab = null;
  let requestingTab = false;
  let estimates = {key: "", at: 0, markets: []};
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const text = el => (el?.textContent || "").trim();
  const visible = el => !!el?.isConnected && el.getClientRects().length > 0;
  const tradePage = () => /^\/trade(?:\/|$)/.test(location.pathname);
  const modButton = 'button[aria-label="Modify position"]';
  const dialogs = () => [...document.querySelectorAll('[role="dialog"]')].filter(visible);

  function value(string) {
    const normalized = String(string ?? "").trim().replaceAll(",", "").replace(/^\$/, "");
    return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) ? Number(normalized) : NaN;
  }

  function position(row) {
    const table = row?.closest("table");
    if (!table) return null;
    const headers = [...(table?.querySelectorAll("thead th") || [])].map(e => text(e).toLowerCase());
    const cell = name => row.cells[headers.indexOf(name)];
    const market = cell("market");
    const spans = [...(market?.querySelectorAll("span") || [])].map(text);
    const [symbol] = spans;
    const side = spans.find(item => /^(Long|Short)$/i.test(item));
    const size = value(text(cell("size")));
    const entry = value(text(cell("entry price")));
    const mark = value(text(cell("mark price")));
    const stopCell = cell("tp / sl");
    const edit = stopCell?.querySelector(modButton);
    const bracket = text(stopCell?.querySelector("p") || stopCell);
    if (!/^[A-Z0-9./_-]{1,24}$/.test(symbol) || !side || !visible(edit) ||
        ![size, entry, mark].every(x => Number.isFinite(x) && x > 0)) return null;
    const pieces = bracket.split(/\s*\/\s*/);
    const stop = pieces.length === 2 ? value(pieces[1]) : NaN;
    const empty = item => !item || /^[-–—]+$/.test(item);
    const clear = pieces.length === 2 ? empty(pieces[1]) : empty(bracket);
    return {symbol, long: /^Long$/i.test(side), size, entry, mark, edit, stop, clear, bracket};
  }

  const fingerprint = p => [p.symbol, p.long, p.size, p.entry].join(":");
  const compatible = (left, right) => fingerprint(left) === fingerprint(right);

  function ticketFees() {
    for (const button of document.querySelectorAll("#place-order button")) {
      const match = text(button).match(/^Taker:\s*([\d.]+)%\s*\|\s*Maker:\s*(-?[\d.]+)%$/i);
      if (match) return {taker: Math.max(0, Number(match[1])), maker: Math.max(0, Number(match[2]))};
    }
    return null;
  }

  function accountLabel() {
    const choices = [...document.querySelectorAll('button[aria-haspopup="listbox"]')]
      .filter(el => visible(el) && /account/i.test(text(el)));
    return choices.length === 1 ? text(choices[0]) : null;
  }

  function pricing(p, market, fees) {
    if (!market || !Number.isInteger(market.decimals) || market.decimals < 0 || market.decimals > 10) return null;
    const sign = p.long ? 1 : -1;
    const factor = 10 ** market.decimals;
    const round = n => (p.long ? Math.ceil(n * factor) : Math.floor(n * factor)) / factor;
    const levels = (p.long ? market.bids : market.asks)
      .map(([price, size]) => [value(price), value(size)])
      .filter(([price, size]) => price > 0 && size > 0)
      .sort(([a], [b]) => sign * (b - a));
    let remaining = p.size;
    let worst;
    for (const [price, size] of levels) {
      remaining -= size;
      if (remaining <= 0) {
        worst = price;
        break;
      }
    }
    if (worst === undefined) return null;
    const slip = Math.max(0.002, sign * (p.mark - worst) / p.mark);
    const fee = raw => raw !== "" && raw != null ? Math.max(0, Number(raw)) : NaN;
    const marketTaker = fee(market.taker);
    const marketMaker = fee(market.maker);
    let breakeven = null;
    if (fees && Number.isFinite(marketTaker) && Number.isFinite(marketMaker)) {
      // Budget the displayed fee plus the public market fee to cover per-market differences.
      const exitFee = (fees.taker + marketTaker) / 100;
      const entryFee = Math.max(exitFee, (fees.maker + marketMaker) / 100);
      const limit = round(p.entry * (1 + sign * entryFee) / (1 - sign * exitFee));
      const trigger = round(limit / (1 - sign * slip));
      const pastTrigger = (Math.round(trigger * factor) + sign) / factor;
      const threshold = round(p.entry * (1 + sign * settings.activation / 100));
      const activation = p.long ? Math.max(threshold, pastTrigger) : Math.min(threshold, pastTrigger);
      if ([limit, trigger, activation].every(price => Number.isFinite(price) && price > 0)) {
        breakeven = {trigger, limit, activation, breakeven: true};
      }
    }
    return {sign, round, slip, breakeven, decimals: market.decimals};
  }

  function target(p, prices, best, previous) {
    if (!prices) return null;
    const {sign, round, slip, breakeven, decimals} = prices;
    const tighter = p.long ? Math.max : Math.min;
    const limits = [];
    if (settings.breakeven && breakeven &&
        (sign * (p.mark - breakeven.activation) >= 0 ||
         (previous?.breakeven && sign * (p.mark - breakeven.trigger) > 0))) {
      limits.push(breakeven);
    }
    if (settings.trailing) {
      const trigger = round(best * (1 - sign * settings.distance / 100));
      if (sign * (p.mark - trigger) > 0) {
        limits.push({trigger, limit: round(trigger * (1 - sign * slip)), breakeven: false});
      }
    }
    if (!limits.length) return null;
    if (previous) limits.push(previous);
    const trigger = tighter(...limits.map(item => item.trigger));
    const limit = tighter(...limits.map(item => item.limit));
    if (![limit, trigger].every(n => Number.isFinite(n) && n > 0) ||
        sign * (p.mark - trigger) <= 0 || sign * (trigger - limit) < 0) return null;
    return {trigger, limit, decimals, breakeven: limits.some(item => item.breakeven)};
  }

  function one(list) {
    return list.length === 1 ? list[0] : null;
  }

  function fields(dialog) {
    if (!dialog || !dialog.textContent.includes("TP/SL for Position")) return null;
    const entries = [...dialog.querySelectorAll("label")].map(label => [text(label), label.control]);
    const tp = entries.findIndex(([label]) => label === "TP Trigger Price");
    const sl = entries.findIndex(([label]) => label === "SL Trigger Price");
    const nearestLimit = group => one(group.filter(([label]) => label === "Limit Price"))?.[1];
    if (tp < 0 || sl <= tp) return null;
    const stopTrigger = entries[sl][1];
    const stopLimit = nearestLimit(entries.slice(sl + 1));
    const takeTrigger = entries[tp][1];
    const takeLimit = nearestLimit(entries.slice(tp + 1, sl));
    if (![stopTrigger, stopLimit, takeTrigger, takeLimit].every(el => el instanceof HTMLInputElement)) return null;
    const buttons = [...dialog.querySelectorAll("button")];
    const entire = one(buttons.filter(button => button.getAttribute("aria-pressed") === "true" &&
      /^Entire Position/.test(text(button))));
    const submit = one(buttons.filter(button => button.type === "submit" && text(button) === "Submit"));
    const close = one(buttons.filter(button => button.getAttribute("aria-label") === "Close"));
    if (!entire || !close || !submit) return null;
    return {stopTrigger, stopLimit, takeTrigger, takeLimit, submit, close};
  }

  function metric(dialog, label) {
    const element = one([...dialog.querySelectorAll("p")].filter(el => text(el) === label));
    return text(element?.nextElementSibling || element?.parentElement?.nextElementSibling);
  }

  function setInput(input, price, decimals) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, price.toFixed(decimals));
    input.dispatchEvent(new InputEvent("input", {bubbles: true, inputType: "insertText", data: input.value}));
  }

  function message(value) {
    if (panel) panel.querySelector('[role="status"]').textContent = value;
  }

  function syncSwitches() {
    for (const button of panel?.querySelectorAll("[aria-pressed]") || []) {
      button.setAttribute("aria-pressed", String(settings[button.dataset.rule]));
    }
  }

  function pause(reason) {
    settings.breakeven = false;
    settings.trailing = false;
    syncSwitches();
    if (!pending) unlockTab();
    message(reason);
  }

  function unlockTab() {
    releaseTab?.();
    releaseTab = null;
  }

  function claimTab() {
    if (releaseTab) return Promise.resolve(true);
    if (!navigator.locks || requestingTab) return Promise.resolve(false);
    requestingTab = true;
    return new Promise(resolve => {
      navigator.locks.request("lighter-stop-desk-armed", {ifAvailable: true}, lock => {
        requestingTab = false;
        if (!lock) return resolve(false);
        return new Promise(release => {
          releaseTab = release;
          resolve(true);
        });
      }).catch(() => {
        requestingTab = false;
        resolve(false);
      });
    });
  }

  function mounted() {
    const ticket = document.getElementById("place-order");
    if (!ticket || !tradePage()) return false;
    if (panel?.isConnected) return true;
    panel = document.createElement("section");
    panel.id = "lighter-native-stops";
    panel.setAttribute("aria-label", "Global stops");
    panel.innerHTML = `
      <div class="lsd-switches">
        <button type="button" data-rule="breakeven" aria-pressed="false">Auto Breakeven</button>
        <button type="button" data-rule="trailing" aria-pressed="false">Trailing Stop</button>
      </div>
      <div role="status">Both off · applies to all perpetual positions</div>
      <ul class="lsd-estimates" aria-label="Breakeven price estimates" hidden></ul>
      <details><summary>Settings</summary>
        <label>Breakeven after <input type="number" data-setting="activation" min="0" max="50" step="0.05" value="0.50">%</label>
        <label>Trail distance <input type="number" data-setting="distance" min="0.01" max="50" step="0.05" value="1.00">%</label>
        <p>Breakeven budgets fees and slippage. A gap can leave a stop-limit unfilled.</p>
      </details>`;
    panel.addEventListener("click", async event => {
      const rule = event.target.closest("button[data-rule]")?.dataset.rule;
      if (!rule) return;
      if (pending && !settings[rule]) {
        message("Check the last stop on Lighter and refresh this tab before resuming.");
        return;
      }
      if (!settings[rule] && !await claimTab()) {
        message("Stop controls are active in another Lighter tab");
        return;
      }
      settings[rule] = !settings[rule];
      if (!settings.breakeven && !settings.trailing && !pending) unlockTab();
      if (rule === "trailing" && settings.trailing) peaks.clear();
      syncSwitches();
      message(settings.breakeven || settings.trailing ?
        "On · manages stops for all visible Positions rows" : "Both off · existing stops stay in place");
    });
    panel.addEventListener("change", event => {
      const input = event.target;
      const key = input.dataset.setting;
      if (!key) return;
      if (input.checkValidity() && Number.isFinite(input.valueAsNumber)) settings[key] = input.valueAsNumber;
      else input.value = settings[key];
    });
    const buy = [...ticket.querySelectorAll('button,[role="checkbox"]')]
      .find(el => text(el) === "Buy / Long");
    const group = buy?.parentElement;
    if (group && group !== ticket && group.parentElement && ticket.contains(group.parentElement)) {
      group.before(panel);
    } else {
      ticket.prepend(panel);
    }
    syncSwitches();
    return true;
  }

  async function sendStop(p, order, snapshotAccount) {
    const uninterrupted = lastInput;
    p.edit.click();
    let dialog;
    let submitted = false;
    try {
      for (let attempts = 0; attempts < 10; attempts++) {
        dialog = one(dialogs());
        if (dialog && fields(dialog)) break;
        await delay(65);
      }
      const form = fields(dialog);
      if (!form || lastInput !== uninterrupted || accountLabel() !== snapshotAccount) return "Stop editor unavailable";
      const current = position(p.edit.closest("tr"));
      if (!current || !compatible(current, p) || current.bracket !== p.bracket ||
          metric(dialog, "Market") !== p.symbol || value(metric(dialog, "Size")) !== p.size ||
          value(metric(dialog, "Entry Price")) !== p.entry) return "Position changed · waiting";
      const existing = managed.get(p.symbol);
      const triggerBefore = form.stopTrigger.value;
      const limitBefore = form.stopLimit.value;
      const takeBefore = [form.takeTrigger.value, form.takeLimit.value];
      if (existing) {
        if (value(triggerBefore) !== existing.trigger || value(limitBefore) !== existing.limit) {
          return "Manual stop change · left in place";
        }
      } else if (value(triggerBefore) > 0 || value(limitBefore) > 0) {
        return "Existing stop · left in place";
      }
      setInput(form.stopTrigger, order.trigger, order.decimals);
      await delay(110);
      const changed = fields(dialog);
      if (!changed || lastInput !== uninterrupted) return "Editor in use · waiting";
      setInput(changed.stopLimit, order.limit, order.decimals);
      await delay(140);
      const ready = fields(dialog);
      const final = position(p.edit.closest("tr"));
      const sign = p.long ? 1 : -1;
      if (!ready || !final || !compatible(final, p) || final.bracket !== p.bracket ||
          !tradePage() || document.hidden || accountLabel() !== snapshotAccount ||
          lastInput !== uninterrupted || !(settings.breakeven || settings.trailing) ||
          sign * (final.mark - order.trigger) <= 0 ||
          value(ready.stopTrigger.value) !== order.trigger || value(ready.stopLimit.value) !== order.limit ||
          ready.takeTrigger.value !== takeBefore[0] || ready.takeLimit.value !== takeBefore[1] ||
          ready.submit.disabled || ready.submit.getAttribute("aria-disabled") === "true") {
        return "Native stop draft could not be verified";
      }
      pending = {p, order, takeBefore, submittedAt: Date.now()};
      submitted = true;
      ready.submit.click();
      return "Submitted · checking Lighter";
    } finally {
      if (!submitted && lastInput === uninterrupted && dialog?.isConnected) fields(dialog)?.close.click();
    }
  }

  async function verifyStop(p, item) {
    const input = lastInput;
    p.edit.click();
    let dialog;
    try {
      for (let attempts = 0; attempts < 10; attempts++) {
        dialog = one(dialogs());
        const form = fields(dialog);
        if (form) {
          return input === lastInput && metric(dialog, "Market") === p.symbol &&
            value(metric(dialog, "Size")) === p.size &&
            value(metric(dialog, "Entry Price")) === p.entry &&
            value(form.stopTrigger.value) === item.order.trigger &&
            value(form.stopLimit.value) === item.order.limit &&
            form.takeTrigger.value === item.takeBefore[0] &&
            form.takeLimit.value === item.takeBefore[1];
        }
        await delay(65);
      }
      return false;
    } finally {
      if (input === lastInput && dialog?.isConnected) fields(dialog)?.close.click();
    }
  }

  async function cycle() {
    if (!tradePage() && releaseTab && !pending) pause("Open Trade to use global stops");
    if (!mounted() || document.hidden) return;
    const label = accountLabel();
    if (!label || (account && label !== account)) {
      if (account) pause("Account changed · switches turned off");
      else if (settings.breakeven || settings.trailing) message("Sign in and select your trading account");
      account = label;
      managed.clear();
      peaks.clear();
      untouched.clear();
      estimates = {key: "", at: 0, markets: []};
      renderEstimates([], [], null);
      return;
    }
    account = label;
    const positions = [...document.querySelectorAll("tr")].map(position).filter(Boolean);
    const unique = positions.filter(p => positions.filter(q => q.symbol === p.symbol).length === 1);
    const fees = ticketFees();
    const key = JSON.stringify([label, unique.map(p => p.symbol).sort()]);
    const automated = releaseTab && (settings.breakeven || settings.trailing);
    const previousInput = lastInput;
    const due = automated || estimates.key !== key || Date.now() - estimates.at >= 6000;
    let snapshot = estimates.key === key ? estimates.markets : [];
    if (unique.length && unique.length <= 25 && due && !pending && !dialogs().length) {
      const result = await chrome.runtime.sendMessage({
        type: "lighter-market-snapshot", symbols: unique.map(p => p.symbol),
      }).catch(() => null);
      if (accountLabel() !== label || !tradePage()) return;
      snapshot = Array.isArray(result) ? result : [];
      estimates = {key, at: Date.now(), markets: snapshot};
    }
    renderEstimates(unique, snapshot, fees);
    if (!releaseTab || (!automated && !pending)) return;
    if (pending) {
      const item = pending;
      const matching = positions.find(p => compatible(p, item.p));
      if (matching?.stop === item.order.trigger && !dialogs().length && Date.now() - lastInput >= 950 &&
          await verifyStop(matching, item) && accountLabel() === label) {
        managed.set(matching.symbol, {...item.order, fingerprint: fingerprint(matching)});
        pending = null;
        if (!settings.breakeven && !settings.trailing) unlockTab();
        message(matching.symbol + " · stop updated on Lighter");
      } else if (Date.now() - item.submittedAt > 9000) {
        pause("Stop update unconfirmed · check Lighter before resuming");
      }
      return;
    }
    if (dialogs().length || document.hidden || lastInput !== previousInput || Date.now() - lastInput < 950) return;
    if (!positions.length) {
      peaks.clear();
      message("Waiting for open positions · keep the Positions tab selected");
      return;
    }
    const symbols = new Set(unique.map(p => p.symbol));
    for (const key of peaks.keys()) if (!symbols.has(key)) peaks.delete(key);
    for (const key of untouched.keys()) if (!symbols.has(key)) untouched.delete(key);
    const candidates = unique.filter(p => {
      if (untouched.get(p.symbol) === fingerprint(p) + ":" + p.bracket) return false;
      const previous = managed.get(p.symbol);
      if (previous && (previous.fingerprint !== fingerprint(p) || previous.trigger !== p.stop)) {
        managed.delete(p.symbol);
      }
      return p.clear || managed.has(p.symbol);
    });
    for (const p of unique) {
      const key = fingerprint(p);
      const best = peaks.get(p.symbol);
      if (!best || best.key !== key) peaks.set(p.symbol, {key, mark: p.mark});
      else best.mark = p.long ? Math.max(best.mark, p.mark) : Math.min(best.mark, p.mark);
    }
    if (!candidates.length) {
      message("Existing manual stops stay in place");
      return;
    }
    if (unique.length > 25) {
      message("More than 25 open positions · automation paused");
      return;
    }
    if (!(settings.breakeven || settings.trailing)) return;
    if (!snapshot.length) {
      message("Waiting for Lighter market data");
      return;
    }
    for (const p of candidates) {
      const current = position(p.edit.closest("tr"));
      if (!current || !compatible(current, p) || current.bracket !== p.bracket) continue;
      const market = snapshot.find(data => data?.symbol === p.symbol);
      const previous = managed.get(p.symbol);
      const order = target(current, pricing(current, market, fees), peaks.get(p.symbol).mark, previous);
      if (!order || (previous?.trigger === order.trigger && previous.limit === order.limit)) continue;
      const result = await sendStop(current, order, label);
      if (result === "Native stop draft could not be verified" || result === "Stop editor unavailable") {
        pause(p.symbol + " · " + result);
      } else {
        if (result === "Manual stop change · left in place" || result === "Existing stop · left in place") {
          untouched.set(p.symbol, fingerprint(p) + ":" + p.bracket);
        }
        message(p.symbol + " · " + result);
      }
      return;
    }
    message(!fees && settings.breakeven ? "Waiting for entry and exit fee rates" :
      managed.size ? "Monitoring · " + managed.size + " managed" : "Waiting for a valid stop level");
  }

  function renderEstimates(positions, markets, fees) {
    const list = panel.querySelector(".lsd-estimates");
    const rows = positions.map(p => {
      const entry = pricing(p, markets.find(data => data?.symbol === p.symbol), fees);
      const model = entry?.breakeven;
      const op = p.long ? "≥" : "≤";
      const show = (price, decimals, minimum = decimals) => price.toLocaleString("en-US", {
        minimumFractionDigits: minimum, maximumFractionDigits: decimals,
      });
      const existing = managed.get(p.symbol);
      const manual = !p.clear && (existing?.trigger !== p.stop || existing?.fingerprint !== fingerprint(p));
      const note = manual ? " · Manual stop stays" : "";
      if (!model) {
        const threshold = p.entry * (1 + (p.long ? 1 : -1) * settings.activation / 100);
        return [p.symbol, "Move threshold ≈ " + show(threshold, 10, 0), "Waiting for fee and depth estimate" + note];
      }
      return [p.symbol, "Est. activation " + op + " " + show(model.activation, entry.decimals),
        "Stop trigger " + show(model.trigger, entry.decimals) + " · Limit " + show(model.limit, entry.decimals) + note];
    });
    const signature = JSON.stringify(rows);
    if (list.dataset.rendered === signature) return;
    list.dataset.rendered = signature;
    list.hidden = rows.length === 0;
    list.replaceChildren(...rows.map(([symbol, activation, detail]) => {
      const row = document.createElement("li");
      const label = document.createElement("strong");
      label.textContent = symbol;
      const level = document.createElement("span");
      level.textContent = activation;
      const extra = document.createElement("small");
      extra.textContent = detail;
      row.append(label, level, extra);
      return row;
    }));
  }

  function noteUserInput(event) {
    if (event.isTrusted) lastInput = Date.now();
  }

  document.addEventListener("pointerdown", noteUserInput, true);
  document.addEventListener("keydown", noteUserInput, true);
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if (!mounted()) return;
      await cycle();
    } catch {
      message("Waiting for Lighter data or controls");
    } finally {
      busy = false;
    }
  }, 1600);
  mounted();
})();
