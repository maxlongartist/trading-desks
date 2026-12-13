(() => {
  'use strict';

  const triggerSelector = '[data-testid="account-selector-trigger"]';
  const ticketSelector = '[data-testid="order-form"]';
  const accountPrefix = 'vest-active-account:';
  const pinKey = 'vest-eval-desk.pin.v1';
  const entrySelector = '[data-testid="submit-long"],[data-testid="submit-short"],[data-testid="chart-plaque-place"]';
  const confirmSelector = '[data-testid="confirm-order-submit"],[data-testid="scale-confirm-submit"]';
  const defaultPresets = [0.5, 1, 2, 5];
  const presetKey = 'vest-eval-desk.size-presets.v1';
  const stopKey = 'vest-eval-desk.auto-stop-roe.v1';
  const stopSelector = 'input[data-testid="tpsl-input-sl"]';
  const stopDrafts = new WeakMap();
  let stopPercent = loadStop();
  let stopButton;
  let stopNote;
  let stopBlock = '';
  let stopReview = null;
  const positionTab = '[data-testid="account-tab-active-positions"]';
  const fundingTabSelector = '[data-testid="account-tab-funding-history"]';
  const positionClose = 'position-close-';
  const closeDialog = '[data-testid="close-dialog"]';
  let presets = loadPresets();
  let closeButton;
  let stopLaunchers;
  let closeControls;
  let closeFeedback;
  let closeStatus;
  let closeLog;
  let closeLogText;
  let closing = false;
  const started = Date.now();
  let pin = loadPin();
  let armed = false;
  let readySince = 0;
  let lastAccount = null;
  let initialRestoreTried = false;
  let restoring = false;
  let restoreError = '';
  let banner;
  let shortcuts;
  const accountSize = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  let status;
  let actions;
  let ticketNote;
  let ticketStatus;
  let ticketArm;
  let mountedTicket;
  let review;
  let observedConfirm = null;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(text, action) {
    const node = element('button', 'ved-button', text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function loadPin() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(pinKey));
      if (saved && validId(saved.id) && validId(saved.owner) && typeof saved.label === 'string') return saved;
    } catch {}
    return null;
  }

  function validId(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
  }

  function savePin(value) {
    try {
      if (value) sessionStorage.setItem(pinKey, JSON.stringify(value));
      else sessionStorage.removeItem(pinKey);
      pin = value;
      return true;
    } catch {
      restoreError = 'Browser storage unavailable';
      return false;
    }
  }

  function committedPath(node) {
    const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'));
    const fiber = node[key];
    if (!fiber) return [];
    const visited = new Set();
    // A shared React subtree can have a return pointer into either tree.
    // Follow only links backed by the parent's child list, up to the live root.
    function walk(child) {
      if (visited.has(child)) return null;
      visited.add(child);
      if (!child.return) return child.stateNode?.current === child ? [child] : null;
      const parents = new Set([child.return, child.return.alternate, child.alternate?.return]);
      for (const parent of parents) {
        for (let sibling = parent?.child; sibling; sibling = sibling.sibling) {
          if (sibling !== child) continue;
          const path = walk(parent);
          if (path) return [child, ...path];
          break;
        }
      }
      return null;
    }
    return walk(fiber) ?? (fiber.alternate && walk(fiber.alternate)) ?? [];
  }

  function readProp(node, read, boundary) {
    for (const fiber of committedPath(node)) {
      if (fiber.stateNode === boundary) break;
      const value = read(fiber.memoizedProps);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  function readNativeSetting(node, property, boundary) {
    if (!node) return undefined;
    const member = new RegExp('\\.' + property + '\\b');
    for (const fiber of committedPath(node)) {
      if (fiber.stateNode === boundary) break;
      for (let hook = fiber.memoizedState; hook; hook = hook.next) {
        // Vest's Zustand hook memoizes its snapshot callback with [store, selector].
        const memo = hook.memoizedState;
        if (!Array.isArray(memo) || typeof memo[0] !== 'function' || !Array.isArray(memo[1])) continue;
        const [store, selector] = memo[1];
        if (typeof store?.getState !== 'function' || typeof selector !== 'function' ||
            !member.test(Function.prototype.toString.call(selector))) continue;
        const state = store.getState();
        if (state && Object.hasOwn(state, property)) return state[property];
      }
    }
    return undefined;
  }

  function activeAccount() {
    const trigger = document.querySelector(triggerSelector);
    if (!trigger) return null;
    const identity = trigger.firstElementChild;
    const avatar = identity?.querySelector(':scope > [aria-hidden="true"]');
    const label = [identity?.children[1]?.textContent, avatar ? '' : trigger.children[1]?.textContent]
      .filter(Boolean).join(' ').trim().replace(/\s+/g, ' ').slice(0, 70) || 'Vest account';
    const copy = identity?.querySelector('button[aria-label]');
    const id = avatar
      ? readNativeSetting(avatar, 'activeAccountId', trigger)
      : copy && readProp(copy, props => validId(props?.text) ? props.text : undefined, trigger);
    if (!validId(id)) return { trigger, label };
    try {
      const keys = Object.keys(sessionStorage).filter(key => key.startsWith(accountPrefix) && sessionStorage.getItem(key) === id);
      const owner = keys.length === 1 ? keys[0].slice(accountPrefix.length) : '';
      if (validId(owner)) return { trigger, id, owner, label };
    } catch {}
    return { trigger, label };
  }

  const onTrade = () => /^\/trade(?:\/|$)/.test(location.pathname);
  const matchesPin = account => Boolean(pin && account?.id === pin.id && account.owner === pin.owner);
  const shortId = id => id.length > 8 ? '…' + id.slice(-8) : '#' + id;

  function syncAccount(account) {
    const key = account?.owner && account.id ? account.owner + ':' + account.id : null;
    if (key !== lastAccount) {
      stopPlans.clear();
      stopFeedback = '';
      lastAccount = key;
      readySince = Date.now();
      armed = false;
      review = null;
      stopReview = null;
    }
  }

  function accountRows(trigger) {
    function collect(children, accept, depth = 0) {
      if (!children || depth > 12) return;
      if (Array.isArray(children)) {
        for (const child of children) collect(child, accept, depth + 1);
      } else if (typeof children === 'object' && children.props) {
        accept(children.props);
        collect(children.props.children, accept, depth + 1);
      }
    }
    return readProp(trigger, props => {
      const children = props?.children;
      if (!Array.isArray(children) || children.length !== 2) return undefined;
      let isTrigger = false;
      collect(children[0], item => { if (item['data-testid'] === 'account-selector-trigger') isTrigger = true; });
      if (!isTrigger) return undefined;
      const rows = new Map();
      collect(children[1], item => {
        const account = item.account;
        const capital = account?.capitalAccount;
        if (!validId(account?.id) || capital?.id !== account.id ||
            typeof capital.startingBalance !== 'bigint' || capital.startingBalance <= 0n) return;
        const dollars = Number(capital.startingBalance) / 1e6;
        if (!Number.isFinite(dollars) || dollars <= 0) return;
        const number = Number.isSafeInteger(capital.index) && capital.index >= 0
          ? '#' + (capital.index + 1) : shortId(account.id);
        rows.set(account.id, { id: account.id, label: number + ' · ' + accountSize.format(dollars) });
      });
      return rows.size ? [...rows.values()] : undefined;
    }) ?? [];
  }

  function renderShortcuts(account) {
    const header = account?.trigger.closest('header');
    const rows = header && account?.owner && account.trigger.getClientRects().length ? accountRows(account.trigger) : [];
    if (!rows.length) {
      shortcuts?.remove();
      return;
    }
    if (!shortcuts) {
      shortcuts = element('div', 'ved-account-shortcuts');
      shortcuts.setAttribute('role', 'group');
      shortcuts.setAttribute('aria-label', 'Vest account shortcuts');
    }
    let anchor = account.trigger;
    while (anchor.parentElement !== header) anchor = anchor.parentElement;
    const navigation = header.querySelector('nav')?.parentElement;
    if (navigation && navigation !== anchor && navigation.parentElement === header) {
      if (shortcuts.parentElement !== navigation) navigation.append(shortcuts);
    } else if (shortcuts.nextElementSibling !== anchor) {
      anchor.before(shortcuts);
    }
    const signature = JSON.stringify([account.owner, rows]);
    if (shortcuts.dataset.signature !== signature) {
      shortcuts.dataset.signature = signature;
      shortcuts.replaceChildren();
      for (const row of rows) {
        const control = button(row.label, event => {
          if (!event.isTrusted || closing || restoring || document.querySelector(
            '.ved-dialog[open],' + confirmSelector
          ) || openDialogs().length) return;
          const current = activeAccount();
          if (current?.owner !== account.owner || current.id === row.id ||
              !accountRows(current.trigger).some(item => item.id === row.id)) return;
          initialRestoreTried = true;
          void switchAccount(current, row.id, row.label);
        });
        control.dataset.account = row.id;
        control.title = 'Switch to ' + row.label + ' (' + shortId(row.id) + ')';
        shortcuts.append(control);
      }
    }
    for (const control of shortcuts.children) {
      const active = control.dataset.account === account.id;
      control.setAttribute('aria-pressed', String(active));
      control.disabled = closing || restoring || active;
    }
  }

  function restore() {
    const account = activeAccount();
    if (pin && account?.owner === pin.owner && !matchesPin(account)) return switchAccount(account, pin.id);
  }

  async function switchAccount(account, id, shortcutLabel) {
    if (restoring || closing) return;
    if (account.trigger.getAttribute('aria-expanded') === 'true') {
      restoreError = 'Close Vest’s account menu, then retry';
      render();
      return;
    }
    const previousPin = pin;
    armed = false;
    review = null;
    stopReview = null;
    restoring = true;
    restoreError = '';
    const samePage = () => onTrade() && pin === previousPin;
    try {
      if (shortcutLabel) document.body.classList.add('ved-switching-account');
      account.trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      for (let attempt = 0; attempt < 15; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50));
        const current = activeAccount();
        if (!samePage() || current?.owner !== account.owner || current.id !== account.id) break;
        if (account.trigger.getAttribute('aria-expanded') !== 'true') continue;
        const menu = document.getElementById(account.trigger.getAttribute('aria-controls'));
        if (shortcutLabel && menu) menu.dataset.vedShortcutMenu = '';
        const rows = [...(menu?.querySelectorAll('[role="menuitem"][data-testid^="account-item-"]') ?? [])];
        const matches = rows.filter(row => !row.hasAttribute('data-disabled') &&
          readProp(row, props => validId(props?.account?.id) ? props.account.id : undefined, menu) === id);
        if (matches.length === 1) {
          matches[0].click();
          for (let settle = 0; settle < 15; settle++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            const selected = activeAccount();
            if (!samePage() || (selected?.owner && selected.owner !== account.owner)) break;
            if (selected?.owner === account.owner && selected.id === id) {
              if (shortcutLabel && previousPin) savePin({ id, owner: account.owner, label: shortcutLabel });
              return;
            }
          }
          break;
        }
        if (rows.length) break;
      }
      if (account.trigger.getAttribute('aria-expanded') === 'true') {
        const menu = document.getElementById(account.trigger.getAttribute('aria-controls'));
        menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      }
      if (pin === previousPin) restoreError = 'Use Vest’s account menu to select the account';
    } finally {
      restoring = false;
      document.body.classList.remove('ved-switching-account');
      render();
    }
  }

  function loadPresets() {
    try {
      const values = JSON.parse(localStorage.getItem(presetKey));
      if (Array.isArray(values) && values.length === 4 &&
          values.every(value => Number.isFinite(value) && value >= 0.01 && value <= 100 &&
            Math.abs(value * 100 - Math.round(value * 100)) < 1e-8)) return values;
    } catch {}
    return defaultPresets;
  }

  function modal(title) {
    const dialog = element('dialog', 'ved-dialog');
    dialog.setAttribute('aria-label', title);
    dialog.append(element('h2', '', title));
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    return dialog;
  }

  function editPresets(event) {
    if (!event.isTrusted || document.querySelector('.ved-dialog[open]')) return;
    const dialog = modal('Edit size presets');
    const fields = element('div', 'ved-preset-fields');
    const inputs = presets.map((value, index) => {
      const label = element('label', '', 'Preset ' + (index + 1) + ' (%)');
      const input = element('input', 'ved-input');
      Object.assign(input, { type: 'number', required: true, min: '0.01', max: '100', step: '0.01', value: String(value) });
      label.append(input);
      fields.append(label);
      return input;
    });
    const error = element('p', '');
    error.setAttribute('role', 'status');
    const controls = element('div', 'ved-actions');
    controls.append(button('Save presets', click => {
      if (!click.isTrusted || !inputs.every(input => input.reportValidity())) return;
      const values = inputs.map(input => input.valueAsNumber);
      try {
        localStorage.setItem(presetKey, JSON.stringify(values));
      } catch {
        error.textContent = 'Browser storage is unavailable.';
        return;
      }
      presets = values;
      dialog.close();
      render();
    }), button('Reset defaults', click => {
      if (click.isTrusted) inputs.forEach((input, index) => { input.value = String(defaultPresets[index]); });
    }), button('Cancel', () => dialog.close()));
    dialog.append(element('p', '', 'These four percentages apply to both Buy and Sell.'), fields, error, controls);
    dialog.showModal();
  }

  function loadStop() {
    try {
      const saved = Number(localStorage.getItem(stopKey));
      if (Number.isFinite(saved) && saved >= 0.01 && saved <= 100 &&
          Math.abs(saved * 100 - Math.round(saved * 100)) < 1e-8) return saved;
    } catch {}
    return null;
  }

  function setNativeInput(input, value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function editStop(event) {
    if (!event.isTrusted || document.querySelector('.ved-dialog[open]')) return;
    const dialog = modal('Automatic stop loss');
    const label = element('label', '', 'Stop loss (% ROE)');
    const input = element('input', 'ved-input');
    Object.assign(input, { type: 'number', required: true, min: '0.01', max: '100', step: '0.01', value: stopPercent ?? '' });
    label.append(input);
    const error = element('p', '');
    error.setAttribute('role', 'status');
    const controls = element('div', 'ved-actions');
    function save(value) {
      try {
        if (value === null) localStorage.removeItem(stopKey);
        else localStorage.setItem(stopKey, String(value));
      } catch {
        error.textContent = 'Browser storage is unavailable.';
        return;
      }
      if (value === null) {
        clearOwnedStop(document.querySelector(ticketSelector));
      }
      stopPercent = value;
      stopReview = null;
      stopBlock = '';
      dialog.close();
      render();
    }
    controls.append(button('Enable auto stop', click => {
      if (click.isTrusted && input.reportValidity()) save(input.valueAsNumber);
    }), button('Turn off', click => {
      if (click.isTrusted) save(null);
    }), button('Cancel', () => dialog.close()));
    dialog.append(element('p', '', 'Vest uses loss as a percentage of position margin (ROE). Its trigger is based on the entry price Vest uses when you submit.'),
      label, error, controls);
    dialog.showModal();
  }

  function selected(ticket, id) {
    return Boolean(ticket.querySelector('[data-testid="' + id + '"][aria-selected="true"]'));
  }

  function reduceControl(ticket) {
    return ticket.querySelector('[data-testid="reduce-only-checkbox"]');
  }

  function ownsStop(input) {
    return Boolean(input?.value && stopDrafts.get(input) === input.value);
  }

  function clearOwnedStop(ticket) {
    const input = ticket?.querySelector(stopSelector);
    if (ownsStop(input)) setNativeInput(input, '');
  }

  function pendingStopSide(input, ticket) {
    if (!input) return null;
    // Vest's native stop editor subscribes to the position record even when
    // its quantity is zero. The Reduce Only control only sees filled size.
    for (const fiber of committedPath(input)) {
      if (fiber.stateNode === ticket) break;
      const props = fiber.memoizedProps;
      if (!Number.isInteger(props?.index) || typeof props?.limitClassName !== 'string' ||
          typeof props?.unit !== 'string') continue;
      for (let hook = fiber.memoizedState; hook; hook = hook.next) {
        const position = hook.memoizedState;
        if (typeof hook.queue?.getSnapshot === 'function' && validId(position?.id) &&
            typeof position.isLong === 'boolean' && Object.keys(position).length === 2) {
          return position.isLong ? 'long' : 'short';
        }
      }
      break;
    }
    return null;
  }

  function stopValue(input, ticket) {
    if (!input?.value.trim() || input.getAttribute('aria-invalid') === 'true') return null;
    const field = readProp(input, props => {
      const match = /^tpsl\.(\d+)\.(triggerPrice|realizedPnl|roePct)$/.exec(props?.name ?? '');
      if (!match || !props.control?._formValues?.tpsl) return undefined;
      const leg = props.control._formValues.tpsl[Number(match[1])];
      return leg && { unit: match[2], value: leg[match[2]] };
    }, ticket);
    const number = value => Number(String(value ?? '').replaceAll(',', ''));
    return field && number(field.value) > 0 && number(field.value) === number(input.value) ? field : null;
  }

  function prepareStop(ticket, account) {
    if (stopPercent === null) return '';
    if (!account?.owner || (pin && !matchesPin(account)) || restoring) return 'Waiting for the selected account.';
    const reduce = reduceControl(ticket);
    if (reduce?.getAttribute('aria-checked') === 'true') return 'Reduce-only ticket.';
    if (!selected(ticket, 'ordertype-tab-market') && !selected(ticket, 'ordertype-tab-limit')) return 'Use Market or Limit for auto stop.';
    if (!reduce) return 'Waiting for Vest’s position controls.';
    if (!reduce.disabled) {
      clearOwnedStop(ticket);
      return 'Existing position. Manage its stop in Vest.';
    }
    if (!Number((ticket.querySelector('input[data-testid="size-input"]')?.value ?? '').replaceAll(',', ''))) return 'Enter an order size to prepare the stop.';
    const toggle = ticket.querySelector('[data-testid="tpsl-toggle"][aria-checked="false"]');
    if (toggle && !toggle.disabled) {
      toggle.click();
      return 'Preparing Vest’s stop.';
    }
    const input = ticket.querySelector(stopSelector);
    const pctTab = ticket.querySelector('[data-testid="tpsl-unit-pct"]');
    if (!input || !pctTab) return 'Waiting for Vest’s TP/SL fields.';
    const pending = pendingStopSide(input, ticket);
    if (pending) {
      clearOwnedStop(ticket);
      return 'Vest sees a pending ' + pending + ' on this market. Review Open Orders before starting a new position.';
    }
    const ownValue = ownsStop(input);
    if (input.value.trim() && (!ownValue || Number(input.value) === stopPercent)) {
      const value = stopValue(input, ticket);
      if (!value || (ownValue && (value.unit !== 'roePct' || Number(value.value) !== stopPercent))) {
        return 'Review the stop in Vest’s TP/SL fields.';
      }
      return ownValue ? 'Stop staged in Vest.' : 'Using your native stop.';
    }
    if (pctTab.getAttribute('aria-selected') !== 'true') {
      if (ticket.querySelector('[data-testid="tpsl-input-tp"]')?.value.trim()) return 'Enter a native stop alongside your take profit.';
      pctTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      return 'Preparing Vest’s percent stop.';
    }
    if (ticket.querySelector('[data-testid="tpsl-limit-switch"][aria-checked="true"]')) return 'Select a market stop or enter a native stop.';
    const value = String(stopPercent);
    setNativeInput(input, value);
    if (input.value === value) stopDrafts.set(input, value);
    return 'Preparing Vest’s stop.';
  }

  function canSubmitWithStop(ticket, account, side) {
    if (!account?.owner || !ticket) return false;
    const reduce = reduceControl(ticket);
    if (reduce?.getAttribute('aria-checked') === 'true') return true;
    if (!reduce || (!selected(ticket, 'ordertype-tab-market') && !selected(ticket, 'ordertype-tab-limit'))) return false;
    const input = ticket.querySelector(stopSelector);
    if (!reduce.disabled) return !ownsStop(input);
    const pending = pendingStopSide(input, ticket);
    if (pending && (side !== pending || ownsStop(input))) return false;
    const value = stopValue(input, ticket);
    if (!value) return false;
    if (stopDrafts.get(input) !== input.value) return true;
    return value.unit === 'roePct' && Number(value.value) === stopPercent &&
      !ticket.querySelector('[data-testid="tpsl-limit-switch"][aria-checked="true"]');
  }

  function activePositionsTab() {
    const tabs = [...document.querySelectorAll(positionTab)].filter(tab => tab.getClientRects().length);
    return tabs.length === 1 && tabs[0].getAttribute('aria-selected') === 'true' ? tabs[0] : null;
  }

  function positionCount(tab) {
    return Number(tab.textContent.match(/\(([0-9]+)\)\s*$/)?.[1] ?? 0);
  }

  function positionBinding(control, id) {
    return readProp(control, props => props?.positionId === id ? props : undefined);
  }

  function positions(account = activeAccount()) {
    const tab = activePositionsTab();
    if (!tab || !account?.owner) return null;
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    if (!panel?.getClientRects().length || panel.getAttribute('role') !== 'tabpanel') return null;
    const controls = [...panel.querySelectorAll('button[data-testid^="' + positionClose + '"]')];
    if (controls.length !== positionCount(tab)) return null;
    const multiAccountTable = Boolean(panel.querySelector('[data-history-toolbar]'));
    const rows = new Map();
    for (const control of controls) {
      const id = control.dataset.testid.slice(positionClose.length);
      if (!validId(id) || !control.getClientRects().length) return null;
      const binding = positionBinding(control, id);
      if (!binding || (multiAccountTable && !validId(binding.accountId))) return null;
      if (binding.accountId !== undefined && binding.accountId !== account.id) continue;
      if (rows.has(id)) return null;
      rows.set(id, control);
    }
    return rows;
  }

  function requireNativeCloseReview(control, id) {
    const binding = positionBinding(control, id);
    if (!binding) throw new Error('Could not verify the native position control.');
    // Vest's current account-scoped row can submit a full close as soon as
    // it is clicked. Verify the live setting before opening even a preview.
    if (binding.accountId !== undefined &&
        readNativeSetting(control, 'oneClickClose') !== false) {
      throw new Error('Enable Close / Flatten confirmation in Vest’s Trading settings and try again.');
    }
  }

  function sameAccount(account) {
    const current = activeAccount();
    return onTrade() && !restoring && current?.owner === account.owner && current.id === account.id;
  }

  function checkBatch(account) {
    if (document.hidden || !sameAccount(account)) throw new Error('Account or trade page changed. Check Active Positions.');
    if (!navigator.onLine) throw new Error('Browser is offline. Check Active Positions when it reconnects.');
  }

  async function waitForClose(account, read, timeout) {
    const until = Date.now() + timeout;
    do {
      checkBatch(account);
      const value = await read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 75));
    } while (Date.now() < until);
    return null;
  }

  async function remountPositions(account, tab, count, tradePath) {
    const funding = tab?.closest('[role="tablist"]')?.querySelector(fundingTabSelector);
    if (!tab || !funding?.matches('button[role="tab"]:not(:disabled)') ||
        positionCount(tab) !== count || location.pathname !== tradePath || openDialogs().length) return false;
    const select = node => node.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true
    }));
    select(funding);
    if (!await waitForClose(account, () => funding.getAttribute('aria-selected') === 'true', 450)) return false;
    if (!tab.isConnected || location.pathname !== tradePath || openDialogs().length) return false;
    select(tab);
    return Boolean(await waitForClose(account, () => activePositionsTab() === tab, 450));
  }

  function quantity(text) {
    const match = /(?:^|\s)([0-9][0-9,]*)(?:\.([0-9]{1,16}))?\s+(\S+)$/.exec(text?.trim() ?? '');
    if (!match) return null;
    const fraction = match[2] ?? '';
    return { units: BigInt(match[1].replaceAll(',', '') + fraction), decimals: fraction.length, asset: match[3] };
  }

  function positionQuantity(control, id) {
    const row = control?.closest('tr,[role="row"]');
    const value = row?.querySelector('[data-testid="position-value-' + id + '"]');
    return quantity(value?.parentElement?.nextElementSibling?.textContent);
  }

  function sameQuantity(a, b) {
    return Boolean(a && b && a.units === b.units && a.asset === b.asset && a.decimals === b.decimals);
  }

  function closePercentField(dialog) {
    const slider = dialog.querySelector('[role="slider"]');
    for (let row = slider?.parentElement; row && row !== dialog; row = row.parentElement) {
      const inputs = row.querySelectorAll('input[inputmode="decimal"]');
      if (inputs.length > 1) return null;
      if (inputs.length === 1) return inputs[0];
    }
    return null;
  }

  function closeForm(button, dialog) {
    return readProp(button, props => {
      if (typeof props?.getValues !== 'function' || typeof props.setValue !== 'function' ||
          !props.control || props.getValues('reduceOnly') !== true) return undefined;
      return props;
    }, dialog);
  }

  function decimalSize(units, decimals) {
    if (!decimals) return String(units);
    const digits = String(units).padStart(decimals + 1, '0');
    return digits.slice(0, -decimals) + '.' + digits.slice(-decimals);
  }

  function sizeUnits(value, decimals) {
    if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) return null;
    const [whole, fraction = ''] = value.split('.');
    if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) return null;
    return BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, '0'));
  }

  function buttonSize(button, original) {
    const amount = quantity(button.textContent);
    return amount?.asset === original.asset
      ? sizeUnits(decimalSize(amount.units, amount.decimals), original.decimals)
      : null;
  }

  function openDialogs() {
    return [...document.querySelectorAll('[role="dialog"]')].filter(dialog =>
      dialog.getAttribute('data-state') !== 'closed' && dialog.getClientRects().length);
  }

  function positionCloseDialog(control, id, record = () => {}) {
    const controlledId = control.getAttribute('aria-controls');
    const dialogs = openDialogs();
    const native = dialogs.filter(dialog => dialog.matches(closeDialog));
    const controlled = controlledId && document.getElementById(controlledId);
    record('dialog', {
      triggerExpanded: control.getAttribute('aria-expanded') === 'true',
      triggerConnected: control.isConnected,
      visibleDialogs: dialogs.length,
      visibleCloseDialogs: native.length,
      linkedElement: Boolean(controlled),
      linkedDialog: controlledId ? native.includes(controlled) : null
    });
    if (dialogs.length !== 1 || native.length !== 1) return null;
    const dialog = dialogs[0];
    if (controlledId) return dialog.id === controlledId ? dialog : null;
    // Older layouts lack aria-controls. Require a matching native position prop.
    const submit = dialog.querySelector('[data-testid="close-submit"]');
    return submit && readProp(submit, props => props?.positionId === id ? id : undefined) === id ? dialog : null;
  }

  function startCloseLog(preview, count, percent) {
    const start = performance.now();
    const lines = ['Vest Eval Desk 1.6.4 | ' + (preview ? 'preview' : 'batch') +
      ' | ' + percent + '% | ' + count + ' reviewed'];
    const previous = new Map();
    closeFeedback.hidden = false;
    closeLog.open = false;
    closeLog.hidden = true;
    return {
      record(stage, fields) {
        if (stage === 'check-reviewed-position') previous.clear();
        const entry = fields ? JSON.stringify(fields) : '';
        if (entry === previous.get(stage)) return;
        previous.set(stage, entry);
        if (lines.length === 40) lines.splice(1, 1);
        lines.push(Math.round(performance.now() - start) + 'ms ' + stage + (entry ? ' ' + entry : ''));
      },
      finish(outcome, completed) {
        lines.push(Math.round(performance.now() - start) + 'ms ' + outcome + ' | ' + completed + ' verified');
        const report = lines.join('\n');
        closeLogText.textContent = report;
        closeLog.hidden = false;
        if (outcome === 'stopped') console.warn('[Vest Eval Desk] Close log\n' + report);
        else console.info('[Vest Eval Desk] Close log\n' + report);
      }
    };
  }

  async function closePositions(account, ids, percent, sizes, preview = false) {
    closing = true;
    let complete = 0;
    const expected = new Set(ids);
    const full = percent === 100;
    const tradePath = location.pathname;
    let notice;
    let outcome = 'stopped';
    const { record, finish } = startCloseLog(preview, ids.length, percent);
    try {
      for (const id of ids) {
        record('check-reviewed-position', { index: complete + 1 });
        checkBatch(account);
        const rows = positions();
        if (!rows || [...rows.keys()].some(key => !expected.has(key))) {
          throw new Error('Active Positions changed. Review the list before trying again.');
        }
        let control = rows.get(id);
        if (!control) {
          if (!full) throw new Error('A reviewed position disappeared. Check Active Positions.');
          expected.delete(id);
          complete++;
          continue;
        }
        const original = full ? positionQuantity(control, id) : sizes.get(id);
        if (!full && !sameQuantity(original, positionQuantity(control, id))) {
          throw new Error('A reviewed position changed size. Check Active Positions.');
        }
        if (control.disabled || openDialogs().length) {
          throw new Error('Vest has a blocked close or a dialog open. Review it before trying again.');
        }
        requireNativeCloseReview(control, id);
        const nativeCount = positionCount(activePositionsTab());
        closeStatus.textContent = 'Checking close ' + (complete + 1) + ' of ' + ids.length + '…';
        record('open-native-dialog');
        control.click();
        let opened = false;
        let reopened = false;
        let missingSince = 0;
        let remounted = false;
        const target = full ? null : original.units * BigInt(percent) / 100n;
        let stagedAt = 0;
        let exactStaged = false;
        let closeIssue = 'Vest’s close dialog did not open for the reviewed position.';
        const order = await waitForClose(account, async () => {
          const dialog = positionCloseDialog(control, id, record);
          if (!dialog) {
            if (opened) throw new Error('Vest’s close dialog was dismissed or changed.');
            if (!control.isConnected) {
              if (reopened) throw new Error('Vest replaced the Close control again. Try the native row Close.');
              const liveRows = positions();
              const replacement = liveRows?.get(id);
              if (!replacement) {
                const tab = activePositionsTab();
                closeIssue = 'Vest stopped rendering the reviewed position. Check Active Positions.';
                record('reviewed-row-missing', { activeTab: Boolean(tab), countMatches: Boolean(tab && positionCount(tab) === nativeCount) });
                missingSince ||= Date.now();
                if (!remounted && Date.now() - missingSince >= 225 && !openDialogs().length &&
                    !document.querySelector(closeDialog + '[data-state="open"]')) {
                  remounted = true;
                  record('remount-active-positions');
                  const restored = await remountPositions(account, tab, nativeCount, tradePath);
                  record('remount-result', { restored });
                }
                return null;
              }
              if (location.pathname !== tradePath || liveRows.size !== rows.size ||
                  [...liveRows.keys()].some(key => !rows.has(key)) ||
                  !sameQuantity(original, positionQuantity(replacement, id))) {
                throw new Error('Vest rebuilt the row and the reviewed position could not be verified.');
              }
              if (replacement.disabled || replacement.getAttribute('aria-expanded') === 'true' ||
                  openDialogs().length || document.querySelector(closeDialog + '[data-state="open"]')) {
                closeIssue = 'Vest replaced the Close control while a dialog was opening or blocked.';
                return null;
              }
              // Remounting the row discards its dialog state. Open the fresh
              // trigger once, before sizing or submitting anything.
              reopened = true;
              requireNativeCloseReview(replacement, id);
              control = replacement;
              record('reopen-native-dialog-after-row-rebuild');
              control.click();
            }
            return null;
          }
          opened = true;
          const button = dialog.querySelector('button[data-testid="close-submit"]');
          const market = dialog.querySelector('[data-testid="ordertype-tab-market"]:is([aria-selected="true"],[data-state="active"])');
          record('market-controls', { marketActive: Boolean(market), submitFound: Boolean(button), submitDisabled: button?.disabled ?? null });
          if (!button || !market) {
            closeIssue = 'The native close dialog opened but its Market tab or submit control was unavailable.';
            return null;
          }
          if (full) {
            const slider = dialog.querySelector('[role="slider"][aria-valuenow="100"]');
            record('full-size', { sliderAt100: Boolean(slider) });
            closeIssue = 'Vest did not enable a full market close.';
            return !button.disabled && slider ? { button, dialog } : null;
          }

          const form = closeForm(button, dialog);
          if (!stagedAt) {
            const preset = dialog.querySelector('button[data-testid="size-pct-' + percent + '"]:not(:disabled)');
            const field = preset ? null : closePercentField(dialog);
            const sizing = preset || field ? null : ticketPercent(dialog);
            record('stage-percent', { method: preset ? 'preset' : field && !field.disabled ? 'field' : sizing ? 'slider' : form ? 'form-only' : 'unavailable' });
            if (preset) preset.click();
            else if (field && !field.disabled) setNativeInput(field, String(percent));
            else if (sizing) sizing.handler(percent);
            else if (!form) {
              closeIssue = 'Could not find Vest’s close size controls.';
              return null;
            }
            stagedAt = Date.now();
            return null;
          }

          const shown = buttonSize(button, original);
          const staged = form ? sizeUnits(form.getValues('quantity'), original.decimals) : shown;
          record('check-quantity', { readable: shown !== null, displayedMatches: shown === target,
            formFound: Boolean(form), stagedMatches: staged === target, submitDisabled: button.disabled });
          if (shown === target && staged === target) {
            if (!button.disabled) return { button, dialog, form, remaining: { ...original, units: original.units - target } };
            closeIssue = 'Vest has the requested size but its market close button is disabled.';
            return null;
          }
          closeIssue = 'Vest’s proposed quantity did not match the requested ' + percent + '%.';
          if (!exactStaged && form && Date.now() - stagedAt >= 300) {
            exactStaged = true;
            record('stage-exact-reduce-only-quantity');
            // Native percent sizing converts through quote currency and may
            // round by display units. Use the exact reduce-only token quantity.
            form.setValue('quantity', decimalSize(target, original.decimals), {
              shouldDirty: true, shouldTouch: true, shouldValidate: true
            });
          }
          return null;
        }, 3500);
        if (!order) throw new Error(closeIssue + ' Review its dialog.');
        record('recheck-before-submit');
        const current = positions()?.get(id);
        if (!current || ((!full || reopened) && !sameQuantity(original, positionQuantity(current, id)))) {
          throw new Error('The position changed before submission. Check Active Positions.');
        }
        checkBatch(account);
        if (positionCloseDialog(current, id) !== order.dialog || !order.dialog.contains(order.button)) {
          throw new Error('Vest’s close dialog changed before submission.');
        }
        if (!full && (order.button.disabled || buttonSize(order.button, original) !== target ||
            (order.form && (order.form.getValues('reduceOnly') !== true ||
              sizeUnits(order.form.getValues('quantity'), original.decimals) !== target)))) {
          throw new Error('Vest’s close quantity changed before submission.');
        }
        if (preview) {
          notice = 'Previewed a ' + percent + '% market close in Vest.';
          outcome = 'preview-ready';
          return;
        }
        record('click-native-submit');
        order.button.click();
        const settled = await waitForClose(account, () => {
          const dialogs = openDialogs();
          if (dialogs.some(dialog => dialog !== order.dialog)) {
            record('native-extra-review');
            throw new Error('Vest requires extra review. Check its dialog before continuing.');
          }
          const remaining = positions();
          if (!remaining || dialogs.includes(order.dialog)) return false;
          return full ? !remaining.has(id) : sameQuantity(order.remaining, positionQuantity(remaining.get(id), id));
        }, 12000);
        if (!settled) throw new Error('Vest has not confirmed the close. Check the position before retrying.');
        if (full) expected.delete(id);
        complete++;
        record('verify-position-change', { completed: complete });
      }
      if (full && positions()?.size !== 0) throw new Error('Review the current list in Active Positions.');
      notice = full ? 'All ' + ids.length + ' reviewed positions are closed.'
        : 'Verified ' + percent + '% market reductions on ' + complete + ' positions, within Vest’s size increments.';
      outcome = 'batch-verified';
    } catch (error) {
      notice = 'Stopped after ' + complete + ' of ' + ids.length + ' positions. ' + error.message;
    } finally {
      closing = false;
      closeStatus.textContent = notice;
      finish(outcome, complete);
      render();
    }
  }

  function reviewClose(event) {
    if (!event.isTrusted || closing || managingStop || restoring || document.querySelector('.ved-dialog[open]')) return;
    const account = activeAccount();
    const rows = positions();
    if (!account?.owner || !rows?.size) return;
    initialRestoreTried = true;
    const ids = [...rows.keys()];
    const dialog = modal('Close all positions');
    const accountLabel = account.label + ' ' + shortId(account.id);
    const detail = element('p', '');
    const input = element('input', 'ved-input');
    Object.assign(input, { type: 'number', min: '1', max: '100', step: '1', value: '100', required: true });
    const slider = element('input', '');
    Object.assign(slider, { type: 'range', min: '1', max: '100', step: '1', value: '100' });
    slider.setAttribute('aria-label', 'Adjust close percentage');
    const label = element('label', 'ved-close-percent', 'Close percentage (%)');
    label.append(input);
    const error = element('p', '');
    error.setAttribute('role', 'status');
    const presets = element('div', 'ved-actions');
    const actions = element('div', 'ved-actions');
    const cancel = button('Cancel', () => dialog.close());
    cancel.autofocus = true;
    function begin(click, preview) {
      if (!click.isTrusted || closing || !input.reportValidity()) return;
      const percent = input.valueAsNumber;
      const current = positions();
      if (!sameAccount(account) || current?.size !== ids.length || ids.some(id => !current.has(id))) {
        dialog.close();
        closeFeedback.hidden = false;
        closeStatus.textContent = 'Account or positions changed. Review them and try again.';
        return;
      }
      const sizes = new Map();
      if (percent < 100) {
        for (const id of ids) {
          const size = positionQuantity(current.get(id), id);
          if (!size || size.units * BigInt(percent) < 100n) {
            error.textContent = 'A position is too small for this percentage, or its size could not be verified.';
            return;
          }
          sizes.set(id, size);
        }
      }
      // Let the review leave the browser's modal layer before opening Vest's.
      dialog.addEventListener('close', () => void closePositions(account, ids, percent, sizes, preview), { once: true });
      dialog.close();
    }
    const preview = button('Preview first position', click => begin(click, true));
    const submit = button('', click => begin(click, false));
    submit.classList.add('ved-danger');
    function update(value) {
      input.value = value;
      if (input.validity.valid) slider.value = value;
      detail.textContent = 'Market close on ' + accountLabel + ' across ' + ids.length + ' active positions.';
      submit.textContent = input.validity.valid ? 'Close ' + value + '% at market' : 'Close positions';
      submit.disabled = !input.validity.valid;
      preview.disabled = submit.disabled;
      error.textContent = '';
    }
    input.addEventListener('input', () => update(input.value));
    slider.addEventListener('input', () => update(slider.value));
    for (const percent of [25, 50, 75, 100]) {
      presets.append(button(percent + '%', click => { if (click.isTrusted) update(String(percent)); }));
    }
    actions.append(cancel, preview, submit);
    dialog.append(detail, label, slider, presets,
      element('p', '', 'Vest applies market size increments and may require extra review. Check Open Orders separately.'), error, actions);
    update('100');
    dialog.showModal();
  }

  function ticketPercent(ticket) {
    const native = defaultPresets.map((_, index) => ticket.querySelector('[data-testid="size-pct-' + (25 * (index + 1)) + '"]'));
    const row = native[0]?.parentElement;
    const slider = row?.previousElementSibling?.querySelector('[role="slider"]');
    if (!slider || native.some(node => node?.parentElement !== row)) return null;
    const handler = readProp(slider, props =>
      typeof props?.value === 'number' && typeof props.onChange === 'function' &&
      props.value === Number(slider.getAttribute('aria-valuenow')) ? props.onChange : undefined, row.parentElement);
    return typeof handler === 'function' ? { native, row, handler } : null;
  }

  function bindPresets(ticket) {
    const contract = ticketPercent(ticket);
    const existing = ticket.querySelector('.ved-presets');
    if (!contract) {
      existing?.remove();
      for (const node of ticket.querySelectorAll('[data-ved-native-preset]')) delete node.dataset.vedNativePreset;
      return;
    }
    if (existing && (existing.parentElement !== contract.row || existing.dataset.values !== presets.join(','))) existing.remove();
    if (existing?.isConnected) return;
    const group = element('div', 'ved-presets');
    group.dataset.values = presets.join(',');
    const buttons = element('div', 'ved-preset-buttons');
    for (const pct of presets) {
      buttons.append(button(pct + '%', event => {
        if (!event.isTrusted || (pin && !matchesPin(activeAccount()))) return;
        // Vest's native size component accepts fractional percentages in its
        // handler, even though its text input and slider round to whole numbers.
        ticketPercent(ticket)?.handler(pct);
      }));
    }
    group.append(buttons, button('Edit %', editPresets));
    group.setAttribute('aria-label', 'Order size presets, percentage of Vest trading power');
    group.title = 'Percentage of Vest’s available order size. Review the native Amount before submitting.';
    for (const node of contract.native) node.dataset.vedNativePreset = '';
    contract.row.append(group);
  }

  function pinCurrent(event) {
    if (!event.isTrusted || restoring) return;
    const account = activeAccount();
    if (!account?.owner) return;
    initialRestoreTried = true;
    restoreError = '';
    if (savePin({ id: account.id, owner: account.owner, label: account.label })) {
      armed = false;
      review = null;
    }
    render();
  }

  function armTicket(event) {
    if (!event.isTrusted || restoring) return;
    const account = activeAccount();
    syncAccount(account);
    if (!matchesPin(account)) return;
    armed = true;
    restoreError = '';
    render();
  }

  const dailyLimitPrefix = 'vest-eval-desk.daily-limit.v1:';
  const easternDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const stopPlans = new Map();
  const positionRulePrefix = 'vest-eval-desk.position-rules.v2:';
  let activeRuleKey;
  let activeRuleData;
  function ruleKey(account) {
    return matchesPin(account) ? positionRulePrefix + account.owner + ':' + account.id + ':' + location.pathname : null;
  }

  function rawRules(key) {
    try { return key ? localStorage.getItem(key) : null; } catch { return null; }
  }

  function readRules(raw) {
    try { return JSON.parse(raw) ?? {}; } catch { return {}; }
  }
  let managingStop = false;
  let stopFeedback = '';
  let nextManagedCheck = 0;
  let interaction = 0;
  for (const name of ['pointerdown', 'keydown']) {
    window.addEventListener(name, event => { if (event.isTrusted) interaction++; }, true);
  }

  function displayedNumber(text) {
    const value = text?.trim().replaceAll('−', '-').replace(/[$,\s]/g, '');
    return /^[+-]?\d+(?:\.\d+)?$/.test(value ?? '') && Number.isFinite(Number(value)) ? Number(value) : null;
  }

  function dailyKey(account) {
    return account?.owner && account?.id ? dailyLimitPrefix + account.owner + ':' + account.id : null;
  }

  function dailyLimit(account) {
    const key = dailyKey(account);
    if (!key) return null;
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (!(saved?.limit > 0) || !Number.isFinite(saved.limit)) return null;
      const day = easternDate.format();
      const values = [...document.querySelectorAll('[data-testid="account-value"]')].filter(node => node.getClientRects().length);
      const equity = values.length === 1 ? displayedNumber(values[0].textContent) : null;
      if (Date.now() - readySince < 1500 || equity === null) return { blocked: true, text: 'Daily lock · waiting for account value' };
      if (saved.day !== day || !Number.isFinite(saved.baseline)) {
        Object.assign(saved, { day, baseline: equity, locked: false });
        localStorage.setItem(key, JSON.stringify(saved));
      }
      const remaining = Math.max(0, Math.round((saved.limit + equity - saved.baseline) * 100) / 100);
      if (!remaining && !saved.locked) {
        saved.locked = true;
        localStorage.setItem(key, JSON.stringify(saved));
      }
      return { blocked: saved.locked, text: saved.locked ? 'Daily loss lock active' : 'Daily loss room $' + remaining.toFixed(2) };
    } catch {
      return { blocked: true, text: 'Daily lock · storage unavailable' };
    }
  }

  function configureDaily(event) {
    if (!event.isTrusted) return;
    const account = activeAccount(), key = dailyKey(account);
    if (!key) return;
    let saved;
    try { saved = JSON.parse(localStorage.getItem(key)) ?? {}; } catch { saved = {}; }
    const raw = window.prompt('Daily equity loss limit for ' + account.label +
      ' ($). Uses the first account value observed each Eastern calendar day. Enter 0 to disable.', saved.limit ?? '');
    if (raw === null || !sameAccount(account)) return;
    const limit = displayedNumber(raw);
    if (limit === null || limit < 0) return;
    if (limit === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ ...saved, limit }));
    render();
  }

  function readManagedPosition(id, control) {
    const row = control?.closest('tr,[role="row"]');
    const field = key => row?.querySelector('[data-testid="position-' + key + '-' + id + '"]');
    const side = field('side')?.textContent.trim().toLowerCase().match(/^(long|short)(?:\s|$)/)?.[1];
    const entryText = field('entry')?.textContent.trim();
    const symbol = field('symbol')?.textContent.trim().toUpperCase();
    const entry = displayedNumber(entryText);
    const mid = displayedNumber(field('markprice')?.textContent);
    const decimals = entryText?.match(/\.(\d+)$/)?.[1].length ?? 0;
    const size = positionQuantity(control, id);
    const editor = row?.querySelector('button[data-testid="tpsl-edit-open-' + id + '"]');
    if (!['long', 'short'].includes(side) || !(entry > 0) || !(mid > 0) || !size || !editor || decimals > 12) return null;
    return { id, side, entry, mid, decimals, size, editor, symbol };
  }

  let feeSchedule;
  let feeScheduleAt = 0;
  let feeRetryAt = 0;
  let loadingFees = false;

  function marketFees(symbol) {
    if (Date.now() - feeScheduleAt < 15 * 60_000) return feeSchedule.get(symbol) ?? null;
    if (!loadingFees && Date.now() >= feeRetryAt) {
      loadingFees = true;
      feeRetryAt = Date.now() + 15000;
      void fetch('https://api-gateway.hz.vestmarkets.com/v3/exchangeInfo', {
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(7000)
      }).then(response => {
        if (!response.ok) throw new Error('Market fee request failed');
        return response.json();
      }).then(data => {
        const rates = new Map();
        for (const market of data.symbols) {
          const maker = displayedNumber(market.makerFee), taker = displayedNumber(market.takerFee);
          const tick = displayedNumber(market.minTickSize);
          if (maker === null || taker === null || taker < 0 || Math.max(maker, taker) >= 1 || !(tick > 0)) continue;
          const fees = { entry: Math.max(maker, taker), exit: taker, tick };
          for (const symbol of [market.symbol, market.displaySymbol]) {
            if (typeof symbol === 'string') rates.set(symbol.toUpperCase(), fees);
          }
        }
        feeSchedule = rates;
        feeScheduleAt = Date.now();
      }).catch(() => {}).finally(() => { loadingFees = false; });
    }
    return null;
  }

  function configurePositionRule(event, kind) {
    if (!event.isTrusted || document.querySelector('dialog[open]') || openDialogs().length) return;
    const account = activeAccount();
    const market = location.pathname.split('/')[2];
    const title = kind === 'be' ? 'Auto breakeven' : 'Auto trailing stop';
    const dialog = modal(title);
    const done = button('Done', () => dialog.close());
    if (!account?.owner || !market || restoring) {
      dialog.append(element('p', '', 'Select your account and market first.'), done);
      dialog.showModal();
      return;
    }
    if (!matchesPin(account)) {
      dialog.append(element('p', '', 'Pin ' + account.label + ' to apply this rule to that account and market.'),
        button('Pin ' + account.label, click => {
          if (!click.isTrusted || !sameAccount(account)) return;
          dialog.close();
          pinCurrent(click);
          if (matchesPin(account)) configurePositionRule(click, kind);
        }), done);
      dialog.showModal();
      return;
    }
    const key = ruleKey(account);
    const saved = readRules(rawRules(key))[kind];
    const form = element('form', 'ved-managed-stop-form');
    function field(label, value, max = '') {
      const group = element('label', '', label);
      const field = element('input', 'ved-input');
      Object.assign(field, { type: 'number', min: '0', step: 'any', value: value ?? '', max, required: true });
      group.append(field);
      form.append(group);
      return field;
    }
    const activation = field('Favorable move in price points', saved?.activation);
    let distance, unit;
    if (kind === 'be') marketFees(market.toUpperCase());
    else {
      distance = field('Trailing distance', saved?.distance);
      unit = element('select', 'ved-input');
      unit.setAttribute('aria-label', 'Trailing distance unit');
      for (const label of ['Points', 'Percent']) unit.add(new Option(label, label.toLowerCase()));
      unit.value = saved?.unit ?? 'points';
      form.append(unit);
    }
    const feedback = element('p', '');
    feedback.setAttribute('role', 'status');
    const submit = element('button', 'ved-button', 'Save and enable');
    submit.type = 'submit';
    function save(config) {
      const current = activeAccount();
      if (!sameAccount(account) || ruleKey(current) !== key) {
        feedback.textContent = 'The account or market changed. Reopen this panel.';
        return;
      }
      try {
        const rules = readRules(rawRules(key));
        if (config) rules[kind] = config;
        else delete rules[kind];
        localStorage.setItem(key, JSON.stringify(rules));
        activeRuleData = undefined;
        dialog.close();
        render();
      } catch { feedback.textContent = 'Could not save the rule.'; }
    }
    form.addEventListener('submit', submitEvent => {
      submitEvent.preventDefault();
      if (!submitEvent.isTrusted || !form.checkValidity()) return;
      const trigger = activation.valueAsNumber;
      const gap = distance?.valueAsNumber;
      if (!(trigger > 0) || (kind === 'trail' && (!(gap > 0) || (unit.value === 'percent' && gap >= 100)))) {
        feedback.textContent = 'Enter a positive trigger and a valid trailing distance.';
        return;
      }
      save(kind === 'be'
        ? { activation: trigger }
        : { activation: trigger, distance: gap, unit: unit.value });
    });
    form.append(feedback, submit);
    if (saved) form.append(button('Turn off', click => { if (click.isTrusted) save(null); }));
    form.append(done);
    dialog.append(element('p', '', account.label + ' · ' + market),
      element('p', '', kind === 'be'
        ? 'After the favorable move, place or tighten a market stop at estimated breakeven. Vest’s market fee schedule supplies the rates automatically. The estimate uses the higher entry fee and a taker exit fee. Slippage and funding can change the result.'
        : 'After the favorable move, trail the best observed price by the selected distance. The stop only moves in a more protective direction.'),
      element('p', '', 'Applies to current and future positions on this account and market. Keep this pinned Vest tab visible on Active Positions. The rule is saved when you reload.'),
      form);
    dialog.showModal();
  }

  function stopCandidate(plan, position, fees) {
    const sign = position.side === 'long' ? 1 : -1;
    const profit = sign * (position.mid - position.entry);
    const factor = 10 ** position.decimals;
    if (plan.trail && (plan.best !== null || profit >= plan.trail)) {
      plan.best = plan.best === null ? position.mid : sign * Math.max(sign * plan.best, sign * position.mid);
    }
    const breakevenReady = fees && plan.be > 0 && !plan.beDone && profit >= plan.be;
    const candidates = [];
    if (breakevenReady) {
      const feePrice = position.entry * (1 + sign * fees.entry) / (1 - sign * fees.exit);
      const rounded = sign * Math.ceil(sign * feePrice / fees.tick - 1e-9) * fees.tick;
      candidates.push(Number(rounded.toFixed(position.decimals)));
    }
    if (plan.best !== null) {
      const gap = plan.unit === 'percent' ? plan.best * plan.gap / 100 : plan.gap;
      candidates.push(plan.best - sign * gap);
    }
    if (!candidates.length) return null;
    const raw = sign * Math.max(...candidates.map(price => sign * price));
    const price = sign * Math.floor(sign * raw * factor + 1e-7) / factor;
    if (!(price > 0) || sign * (position.mid - price) < 1 / factor - 1e-9 ||
        (plan.last !== null && sign * (price - plan.last) < 1 / factor - 1e-9)) return null;
    return { price, text: price.toFixed(position.decimals), sign, breakevenReady };
  }

  function editorFor(position) {
    const editorId = position.editor.getAttribute('aria-controls');
    const dialog = editorId && document.getElementById(editorId);
    if (!dialog || !openDialogs().includes(dialog) ||
        !dialog.querySelector('[data-testid="position-entry-' + position.id + '"]')) return null;
    return dialog;
  }

  async function applyManagedStop(plan, position, target) {
    const { account } = plan;
    const originalInteraction = interaction;
    const stillArmed = () => {
      checkBatch(account);
      const current = readManagedPosition(position.id, positions()?.get(position.id));
      if (ruleKey(account) !== plan.key || rawRules(plan.key) !== plan.raw || stopPlans.get(position.id) !== plan ||
          interaction !== originalInteraction || !current || current.entry !== position.entry ||
          current.side !== position.side || !sameQuantity(current.size, position.size)) {
        throw new Error('Position or active ticket changed');
      }
      return current;
    };
    const wait = (read, timeout = 2000) => waitForClose(account, () => { stillArmed(); return read(); }, timeout);
    const openEditor = async () => {
      const current = stillArmed();
      if (openDialogs().length || document.querySelector('dialog[open]')) throw new Error('Another dialog is open');
      current.editor.click();
      const dialog = await wait(() => editorFor(current));
      if (!dialog) throw new Error('Could not verify Vest’s stop editor');
      return dialog;
    };
    const readStop = dialog => {
      const inputs = dialog.querySelectorAll('input[data-testid^="tpsl-edit-sl-input-"]');
      const qty = dialog.querySelector('[data-testid="tpsl-edit-sl-qty-0"]');
      const sizeUnit = dialog.querySelector('[data-testid="tpsl-edit-sl-size-unit-0"]')?.dataset.unit;
      const sizeMatches = sizeUnit === 'pct' ? displayedNumber(qty?.value) === 100
        : sizeUnit === 'token' && sizeUnits(qty?.value, position.size.decimals) === position.size.units;
      if (inputs.length !== 1 || !inputs[0].matches('[data-testid="tpsl-edit-sl-input-0"]') || !sizeMatches ||
          dialog.querySelector('[data-testid="tpsl-edit-sl-unit-0"]')?.dataset.unit !== 'price' ||
          dialog.querySelector('[data-testid="tpsl-edit-sl-execution-0"]')?.textContent.trim().toLowerCase() !== 'market') {
        throw new Error('Requires one full-size market stop in Price mode');
      }
      const price = displayedNumber(inputs[0].value);
      if (!(price > 0) && inputs[0].value.trim() !== '') throw new Error('Could not read the existing stop price');
      return { input: inputs[0], price };
    };
    const cancel = dialog => {
      const button = [...dialog.querySelectorAll('button[type="button"]')]
        .find(control => control.textContent.trim().toLowerCase() === 'cancel');
      if (button && interaction === originalInteraction) button.click();
    };
    let dialog;
    try {
      dialog = await openEditor();
      const existing = readStop(dialog);
      if (existing.price !== null && target.sign * (target.price - existing.price) <= 0) {
        plan.last = existing.price;
        if (target.breakevenReady) plan.beDone = true;
        cancel(dialog);
        return;
      }
      if (dialog.querySelector('button[data-testid="tpsl-edit-submit"]')?.disabled !== true) {
        throw new Error('Vest’s editor already has pending changes');
      }
      setNativeInput(existing.input, target.text);
      const submit = await wait(() => {
        const current = stillArmed();
        const parsed = readStop(dialog);
        const button = dialog.querySelector('button[data-testid="tpsl-edit-submit"]');
        return parsed.price === target.price && parsed.input.getAttribute('aria-invalid') !== 'true' &&
          button && !button.disabled && target.sign * (current.mid - target.price) > 0 ? button : null;
      });
      if (!submit) throw new Error('Vest did not accept the stop price');
      stillArmed();
      submit.click();
      if (!await wait(() => !openDialogs().includes(dialog), 5000)) throw new Error('Stop save could not be confirmed');
      dialog = await openEditor();
      if (readStop(dialog).price !== target.price) throw new Error('Saved stop price could not be verified');
      plan.last = target.price;
      if (target.breakevenReady) plan.beDone = true;
      stopFeedback = 'Stop verified at ' + target.text + '.';
      cancel(dialog);
    } catch (error) {
      if (dialog && openDialogs().includes(dialog)) cancel(dialog);
      throw error;
    }
  }

  function managePositions(account, rows) {
    const key = ruleKey(account);
    const raw = rawRules(key);
    if (activeRuleKey !== key || activeRuleData !== raw) {
      activeRuleKey = key;
      activeRuleData = raw;
      stopPlans.clear();
      stopFeedback = '';
    }
    const { be, trail } = readRules(raw);
    const marketId = location.pathname.split('/')[2]?.toUpperCase();
    const fees = be && marketId ? marketFees(marketId) : null;
    for (const [launcher, rule, name] of [[stopLaunchers[0], be, 'Auto breakeven'], [stopLaunchers[1], trail, 'Auto trailing']]) {
      const state = rule && rows && !document.hidden && (rule !== be || fees) ? ' · on' : ' · paused';
      const label = name + (rule ? state : '');
      launcher.title = rule === be && be && !fees ? 'Waiting for Vest market fee data' : '';
      if (launcher.textContent !== label) launcher.textContent = label;
    }
    if ((!be && !trail) || !rows || !key || restoring || !navigator.locks ||
        Date.now() - readySince < 1500 || document.hidden || closing || managingStop ||
        openDialogs().length || document.querySelector('dialog[open]')) return;
    const market = marketId?.split('-')[0];
    for (const id of stopPlans.keys()) if (!rows.has(id)) stopPlans.delete(id);
    for (const [id, control] of rows) {
      const position = readManagedPosition(id, control);
      if (!position || position.symbol !== market) continue;
      let plan = stopPlans.get(id);
      if (!plan || !sameQuantity(position.size, plan.position.size) || position.entry !== plan.position.entry ||
          position.side !== plan.position.side) {
        plan = { account, key, raw, position, be: be?.activation, trail: trail?.activation, gap: trail?.distance, unit: trail?.unit,
          best: null, last: null, beDone: false };
        stopPlans.set(id, plan);
      }
      if (plan.failed) continue;
      const target = stopCandidate(plan, position, fees);
      if (!target || Date.now() < nextManagedCheck) continue;
      nextManagedCheck = Date.now() + 3000;
      managingStop = true;
      void navigator.locks.request('ved-stops:' + account.id, { ifAvailable: true }, async lock => {
        if (lock) await applyManagedStop(plan, position, target);
      }).catch(error => {
        plan.failed = true;
        stopFeedback = 'Position management paused · ' + error.message + '. Review Vest’s stop, then save the rule again.';
      }).finally(() => { managingStop = false; });
      break;
    }
  }

  let scalePlanner;
  function bindScalePlanner(ticket) {
    const count = ticket?.querySelector('input[data-testid="scale-orders-count"]');
    if (!count?.getClientRects().length) {
      scalePlanner?.remove();
      return;
    }
    if (!scalePlanner) {
      scalePlanner = button('Extended scale planner', event => {
        if (!event.isTrusted || document.querySelector('dialog[open]') || openDialogs().length) return;
        const current = document.querySelector(ticketSelector);
        if (!current?.querySelector('[data-testid="scale-orders-count"]')?.getClientRects().length) return;
        showScalePlanner(current);
      });
      scalePlanner.classList.add('ved-scale-planner');
    }
    if (scalePlanner.parentElement !== ticket) ticket.append(scalePlanner);
  }

  function showScalePlanner(ticket) {
    const dialog = modal('Extended scale planner');
    const controls = element('form', 'ved-scale-fields');
    controls.addEventListener('submit', event => event.preventDefault());
    const native = selector => ticket.querySelector(selector)?.value ?? '';
    function field(label, value, min, max, step = 'any') {
      const wrapper = element('label', '', label);
      const input = element('input', 'ved-input');
      Object.assign(input, { type: 'number', value, min, max, step, required: true });
      wrapper.append(input);
      controls.append(wrapper);
      return input;
    }
    const start = field('Start price', native('[data-testid="price-input"]'), '0', '');
    const end = field('End price', native('[data-testid="scale-end-price"]'), '0', '');
    const count = field('Count', native('[data-testid="scale-orders-count"]') || '10', '2', '20', '1');
    const skew = field('Size skew', native('input[name="scale.sizeSkew"]') || '2', '1', '10');
    const quantity = field('Total quantity (optional)', '', '0', '');
    quantity.required = false;
    const direction = element('select', 'ved-input');
    for (const label of ['Start', 'Even', 'End']) direction.add(new Option(label, label));
    const directionLabel = element('label', '', 'Largest orders toward ');
    directionLabel.append(direction);
    controls.append(directionLabel);
    const status = element('p', '');
    status.setAttribute('role', 'status');
    const ladder = element('div', 'ved-scale-ladder');
    const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8, useGrouping: false });
    let csv = '';
    const copy = button('Copy ladder CSV', async event => {
      if (!event.isTrusted || !csv) return;
      try {
        await navigator.clipboard.writeText(csv);
        status.textContent = 'Ladder copied.';
      } catch {
        status.textContent = 'Clipboard access is unavailable.';
      }
    });
    const account = activeAccount();
    const apply = button('Apply to Scale ticket', async event => {
      if (!event.isTrusted || apply.disabled || !account?.owner || !sameAccount(account) ||
          document.querySelector(ticketSelector) !== ticket || !ticket.isConnected) return;
      const inputs = ['[data-testid="price-input"]', '[data-testid="scale-end-price"]',
        '[data-testid="scale-orders-count"]', 'input[name="scale.sizeSkew"]'];
      const mode = [...ticket.querySelectorAll('button[aria-pressed]')]
        .filter(control => control.textContent.trim() === direction.value);
      if (mode.length !== 1 || !inputs.every(selector => ticket.querySelector(selector))) {
        status.textContent = 'Could not identify every native Scale control.';
        return;
      }
      mode[0].click();
      const values = [start.value, end.value, count.value, direction.value === 'Even' ? '1' : skew.value];
      for (const [index, selector] of inputs.entries()) {
        const input = ticket.querySelector(selector);
        if (!input?.isConnected || !sameAccount(account) || !dialog.open) return;
        setNativeInput(input, values[index]);
      }
      await new Promise(resolve => setTimeout(resolve, 100));
      const confirmed = dialog.open && sameAccount(account) &&
        inputs.every((selector, index) => Number(ticket.querySelector(selector)?.value) === Number(values[index]));
      status.textContent = confirmed ? 'Values applied. Review Vest’s Scale ticket.' : 'Vest did not accept every value. Review the native ticket.';
    });
    function preview() {
      csv = '';
      apply.disabled = true;
      const first = start.valueAsNumber, last = end.valueAsNumber, legs = count.valueAsNumber;
      const ratio = direction.value === 'Even' ? 1 : skew.valueAsNumber;
      const total = quantity.valueAsNumber;
      ladder.replaceChildren();
      copy.disabled = true;
      skew.disabled = direction.value === 'Even';
      if (!controls.checkValidity() || !(first > 0) || !(last > 0) || (quantity.value && !(total > 0))) {
        status.textContent = 'Enter positive prices, 2–20 orders and skew from 1–10.';
        return;
      }
      const weights = Array.from({ length: legs }, (_, i) => {
        const step = direction.value === 'Start' ? legs - 1 - i : i;
        return ratio ** (step / (legs - 1));
      });
      const sum = weights.reduce((a, b) => a + b, 0);
      const table = element('table', '');
      const head = table.createTHead().insertRow();
      const headings = ['Leg', 'Price', 'Share', ...(total > 0 ? ['Quantity'] : [])];
      headings.forEach(title => head.append(element('th', '', title)));
      const body = table.createTBody();
      const lines = [headings.join(',')];
      for (const [i, weight] of weights.entries()) {
        const price = format.format(first + (last - first) * (i / (legs - 1)));
        const share = weight / sum;
        const row = [String(i + 1), price, format.format(share * 100) + '%'];
        if (total > 0) row.push(format.format(total * share));
        const tr = body.insertRow();
        row.forEach(value => tr.append(element('td', '', value)));
        lines.push(row.join(','));
      }
      const exceedsNative = legs > 10 || ratio > 2;
      status.textContent = legs + ' legs · largest to smallest ' + format.format(ratio) + ':1' +
        (exceedsNative ? ' · Above Vest’s native limits. CSV only.' : '');
      ladder.append(table);
      csv = lines.join('\n');
      copy.disabled = false;
      apply.disabled = !account?.owner || legs > 10 || ratio > 2;
    }
    controls.addEventListener('input', preview);
    dialog.append(element('p', '', 'Vest accepts up to 10 orders and 2× skew in its Scale ticket. You can apply values within those limits. Preview prices and quantities are before Vest’s tick and size rounding. No orders are sent.'),
      controls, status, ladder, apply, copy, button('Done', () => dialog.close()));
    preview();
    dialog.showModal();
  }

  function render() {
    if (!onTrade()) {
      if (banner) banner.hidden = true;
      shortcuts?.remove();
      armed = false;
      review = null;
      stopPlans.clear();
      return;
    }
    const account = activeAccount();
    syncAccount(account);
    renderShortcuts(account);
    const ticket = document.querySelector(ticketSelector);
    if (ticket) bindPresets(ticket);
    bindScalePlanner(ticket);

    if (!banner) {
      banner = element('div', 'ved-banner');
      status = element('div', 'ved-status');
      status.setAttribute('role', 'status');
      actions = element('div', 'ved-actions');
      closeButton = button('Close all positions', reviewClose);
      closeButton.classList.add('ved-danger');
      closeStatus = element('span', 'ved-close-status');
      closeStatus.setAttribute('role', 'status');
      closeLog = element('details', 'ved-close-log');
      closeLog.hidden = true;
      closeLogText = element('pre', '');
      closeLog.append(element('summary', '', 'Close log'), closeLogText);
      closeFeedback = element('div', 'ved-close-feedback');
      const dismiss = button('Dismiss', () => { closeFeedback.hidden = true; });
      closeFeedback.append(dismiss, closeStatus, closeLog);
      closeControls = element('div', 'ved-close-controls');
      stopLaunchers = [button('Auto breakeven', event => configurePositionRule(event, 'be')),
        button('Auto trailing', event => configurePositionRule(event, 'trail'))];
      closeControls.append(closeButton, ...stopLaunchers);
      banner.append(status, actions);
    }
    const marketTicker = [...document.querySelectorAll('footer[translate="no"] > div > ul')]
      .find(list => list.closest('footer').getClientRects().length)?.parentElement;
    if (marketTicker) {
      if (banner.previousElementSibling !== marketTicker) marketTicker.after(banner);
    } else if (banner.parentElement !== document.body) {
      document.body.append(banner);
    }
    banner.classList.toggle('ved-footer-banner', Boolean(marketTicker));
    banner.classList.toggle('ved-bottom-banner', !marketTicker);
    banner.hidden = false;
    const fundingTab = [...document.querySelectorAll(fundingTabSelector)]
      .find(tab => tab.getClientRects().length);
    const tabList = fundingTab?.closest('[role="tablist"]');
    if (fundingTab && tabList) {
      if (closeControls.previousElementSibling !== fundingTab) fundingTab.after(closeControls);
      if (closeFeedback.previousElementSibling !== tabList) tabList.after(closeFeedback);
    } else {
      closeControls.remove();
      closeFeedback.remove();
    }
    const stopHost = tabList ? closeControls : banner;
    for (const launcher of stopLaunchers) {
      if (launcher.parentElement !== stopHost) stopHost.append(launcher);
    }
    const openPositions = !restoring ? positions(account) : null;
    closeButton.disabled = closing || managingStop || !openPositions?.size;
    managePositions(account, openPositions);
    const daily = dailyLimit(account);
    closeButton.title = openPositions ? 'Market close positions on the active account'
      : 'Open Positions on a verified account, clear filters, and turn off Group by market';

    if (ticket !== mountedTicket) {
      ticketNote?.remove();
      ticketNote = ticket && element('div', 'ved-ticket-note');
      if (ticketNote) {
        ticketStatus = element('span', 'ved-ticket-status');
        ticketArm = button('Arm this ticket', armTicket);
        stopButton = button('Auto SL off', editStop);
        stopNote = element('span', 'ved-stop-note');
        stopNote.setAttribute('role', 'status');
        ticketNote.append(ticketStatus, ticketArm, stopButton, stopNote);
        ticket.prepend(ticketNote);
      }
      mountedTicket = ticket;
    }

    const match = matchesPin(account);
    const tone = !pin ? 'neutral' : match && armed ? 'ready' : 'locked';
    const current = account?.id ? account.label + ' ' + shortId(account.id) : 'Account identity unavailable';
    const expected = pin && pin.label + ' ' + shortId(pin.id);
    const headline = !pin ? 'Account guard off'
      : restoring ? 'Switching account'
      : !match ? 'Ticket locked · expected ' + expected
      : armed ? 'Ticket armed' : 'Ticket locked · review and arm';
    const message = headline + ' | ' + current + (restoreError ? ' · ' + restoreError : '') + (stopBlock ? ' · ' + stopBlock : '') +
      (daily ? ' · ' + daily.text : '') + (stopFeedback ? ' · ' + stopFeedback : '');
    banner.dataset.tone = tone;
    if (status.textContent !== message) status.textContent = message;
    if (account?.trigger) account.trigger.dataset.vedTone = tone;
    if (ticketNote) {
      ticketNote.dataset.tone = tone;
      if (ticketStatus.textContent !== message) ticketStatus.textContent = message;
      ticketArm.hidden = !pin || !match || armed || restoring;
      const stopLabel = stopPercent === null ? 'Auto SL off' : 'Auto SL ' + stopPercent + '% ROE';
      if (stopButton.textContent !== stopLabel) stopButton.textContent = stopLabel;
      const detail = prepareStop(ticket, account);
      if (stopNote.textContent !== detail) stopNote.textContent = detail;
    }
    const signature = [tone, Boolean(account?.owner), match, restoring].join(':');
    if (actions.dataset.signature !== signature) {
      actions.dataset.signature = signature;
      actions.replaceChildren();
      if (account?.owner && !restoring) actions.append(button('Daily loss lock', configureDaily));
      if (pin && match && !armed) actions.append(button('Arm this ticket', armTicket));
      if (pin && !match && !restoring && account?.owner === pin.owner) {
        actions.append(button('Restore pin', event => {
          if (event.isTrusted) {
            initialRestoreTried = true;
            void restore();
          }
        }));
      }
      if (!match && account?.owner && !restoring) actions.append(button(pin ? 'Pin current instead' : 'Pin current account', pinCurrent));
      if (pin && !restoring) actions.append(button('Clear pin', event => {
        if (!event.isTrusted) return;
        if (savePin(null)) {
          armed = false;
          review = null;
          restoreError = '';
          initialRestoreTried = true;
          render();
        }
      }));
    }
    if (pin && !match && account?.owner === pin.owner && !initialRestoreTried &&
        Date.now() - started > 1500 && Date.now() - started < 15000 && Date.now() - readySince > 350 &&
        !document.hidden && account.trigger.getAttribute('aria-expanded') !== 'true') {
      initialRestoreTried = true;
      void restore();
    }
    const confirm = document.querySelector(confirmSelector);
    if (!confirm && observedConfirm) {
      review = null;
      stopReview = null;
    }
    observedConfirm = confirm;
  }

  function guard(event) {
    if (!onTrade() || !(event.target instanceof Element)) return;
    if (closing && event.target.closest(triggerSelector + ',[role="menuitem"][data-testid^="account-item-"]')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const target = event.target;
    const accountRow = target.closest('[role="menuitem"][data-testid^="account-item-"]');
    if (event.isTrusted && (target.closest(triggerSelector) || accountRow)) initialRestoreTried = true;
    if (event.isTrusted && accountRow && (event.type === 'click' || event.key === 'Enter' || event.key === ' ')) {
      armed = false;
      review = null;
      stopReview = null;
    }
    const confirmation = event.type === 'click' && target.closest(confirmSelector);
    if (confirmation?.matches?.('[data-testid="confirm-order-submit"]') &&
        readProp(confirmation, props => validId(props?.positionId) ? props.positionId : undefined)) return;
    const entry = event.type === 'click' ? target.closest(entrySelector) :
      event.type === 'keydown' && event.key === 'Enter' && target.matches('[data-testid="chart-plaque-order-size"]') &&
        target.closest('[data-testid="chart-plaque-new-order"]') ||
      event.type === 'submit' && (target.matches(ticketSelector) || target.closest(ticketSelector) || target.querySelector(ticketSelector));
    if (!confirmation && !entry) return;
    const account = activeAccount();
    syncAccount(account);
    const ticketForLimit = target.closest(ticketSelector) ?? (event.type === 'submit' ? target.querySelector(ticketSelector) : null);
    const reducing = confirmation
      ? readProp(confirmation, props => props?.reduceOnly === true ? true : undefined)
      : Boolean(ticketForLimit && reduceControl(ticketForLimit)?.getAttribute('aria-checked') === 'true');
    if (!reducing && dailyLimit(account)?.blocked) {
      event.preventDefault();
      event.stopImmediatePropagation();
      render();
      return;
    }
    if (restoring || (pin && (!armed || !matchesPin(account) || (confirmation && review !== pin.id)))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      restoreError = confirmation && matchesPin(account) && armed
        ? 'Dismiss the old confirmation and start from the ticket'
        : 'Order action blocked by the account guard';
      render();
      return;
    }
    if (stopPercent !== null) {
      const key = account?.owner && account.owner + ':' + account.id + ':' + location.pathname;
      const ticket = target.closest(ticketSelector) ??
        (event.type === 'submit' ? target.querySelector(ticketSelector) : confirmation ? mountedTicket : null);
      const submitter = event.type === 'submit' ? event.submitter : entry;
      const side = submitter?.dataset?.testid === 'submit-long' ? 'long'
        : submitter?.dataset?.testid === 'submit-short' ? 'short' : null;
      const input = ticket?.querySelector(stopSelector);
      const pending = ticket && reduceControl(ticket)?.disabled && pendingStopSide(input, ticket);
      const reviewMatches = stopReview && stopReview.key === key &&
        (!pending || (!stopReview.auto && stopReview.side === pending));
      if (!key || (confirmation ? !reviewMatches : !canSubmitWithStop(ticket, account, side))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        stopBlock = confirmation ? 'Start a new order with the stop visible.'
          : pending ? 'Review Open Orders for the pending ' + pending + '.'
          : ticket ? 'Review the native stop before submitting.' : 'Auto SL requires the main Market or Limit ticket.';
        render();
        return;
      }
      stopReview = confirmation ? null : { key, side, auto: ownsStop(input) };
      stopBlock = '';
    }
    review = !confirmation && pin ? pin.id : null;
  }

  for (const event of ['click', 'keydown', 'submit']) window.addEventListener(event, guard, true);
  window.addEventListener('storage', event => {
    if (event.key === presetKey || event.key === null) presets = loadPresets();
    if (event.key === stopKey || event.key === null) {
      stopPercent = loadStop();
      if (stopPercent === null) clearOwnedStop(document.querySelector(ticketSelector));
      stopReview = null;
      stopBlock = '';
    }
  });
  setInterval(render, 250);
})();
