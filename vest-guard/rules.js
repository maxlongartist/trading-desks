/**
 * Vest Markets prop-firm math.
 *
 * Single source of truth for the Host tools in `index.js`. The Client half of
 * `@local/vest-desk` is generated from this file by `vest-desk/build.mjs`, and
 * `test/parity.test.mjs` compares the two copies, so both surfaces always
 * compute the same floors.
 *
 * Rules encoded here were checked against Vest's own docs and two independent
 * rule reviews on 2026-11-02. Vest allows its program to change at any time and
 * has shipped rule changes without a changelog: treat this as a model of the
 * published rulebook, not as the account's live risk engine.
 *
 * Sources:
 * - https://docs.vestmarkets.com/vest-capital/overview
 * - https://docs.vestmarkets.com/vest-capital/loss-limits
 * - https://www.alphaexcapital.com/prop-trading/vest-markets-rules (checked 2026-10-15)
 * - https://propfirm.compare/propfirm/vest-markets/challenges (configurable tiers)
 */

/** The daily loss limit resets at this wall-clock time in New York. */
export const RESET_HOUR = 20;
export const RESET_ZONE = 'America/New_York';

/** Published program facts, as data. Returned verbatim by the rules tool. */
export const RULESET = Object.freeze({
  provider: 'Vest Markets',
  asOf: '2026-11-02',
  docs: 'https://docs.vestmarkets.com/vest-capital/overview',
  accountSizesUsd: [500, 1000, 2000, 5000, 10000, 25000, 50000],
  maxAllocationUsd: 500000,
  defaults: Object.freeze({
    stage: 'evaluation',
    drawdownPct: 6,
    profitTargetPct: 10,
    dailyLimitPct: 0,
    profitSplitPct: 95,
    instantDrawdownPct: 4,
  }),
  evaluation: Object.freeze({
    drawdown: 'Static max drawdown set once at creation and never trailing: 6% of starting capital by default (6%, 7% or 8% at checkout).',
    profitTarget: '10% of account size by default (5%, 10%, 15% or 20% at checkout).',
    dailyLimit: 'Optional daily loss limit, commonly 3% or 4% (3%, 4% or 5% at checkout), resetting at 20:00 America/New_York.',
    mechanics: 'The daily floor sits below the balance struck at the 20:00 reset. That reset balance counts reserved collateral and excludes unrealized PnL; the floor check uses current equity with unrealized PnL included. Withdrawals lower the floor dollar for dollar.',
  }),
  instant: Object.freeze({
    drawdown: 'The fee is the drawdown budget (for example $10 on the $500 account); no profit target, no daily limit and no minimum trading days.',
    funded: 'Instant accounts are funded immediately, so funded-account restrictions apply.',
  }),
  funded: Object.freeze({
    bans: ['API trading', 'XRP', 'HYPE'],
    conduct: 'Opposite positions across your own accounts are prohibited, as is using a VPN to circumvent restrictions.',
    caps: 'At most 10 live funded accounts and 100 evaluation accounts per person, one user account.',
  }),
  split: 'Up to 95% of profit, chosen at checkout (70%, 80%, 90% or 95%).',
  breach: 'Touching either floor closes the account immediately and permanently: no warning, no reset, no lockout, no appeal.',
  caveat: 'Vest may modify, suspend or terminate the program at any time and has changed rules without a changelog. Screenshot the rulebook on purchase day and re-check the docs before sizing.',
});

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const USD0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

function usd(value) {
  const n = Number(value);
  return Number.isFinite(n) ? USD.format(n) : '—';
}

function num(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Uppercase base ticker: "hype-usdt" and "XRPUSD" become "HYPE" and "XRP". */
export function baseSymbol(symbol) {
  let compact = String(symbol ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const suffixes = ['USDT', 'USDC', 'PERP', 'USD'];
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const suffix of suffixes) {
      if (compact.endsWith(suffix) && compact.length > suffix.length) {
        compact = compact.slice(0, -suffix.length);
        stripped = true;
        break;
      }
    }
  }
  return compact;
}

const zoneFormatters = new Map();

function zoneFormatter(timeZone) {
  let formatter = zoneFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    zoneFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function partsIn(ms, timeZone = RESET_ZONE) {
  const parts = zoneFormatter(timeZone).formatToParts(new Date(ms));
  const out = {};
  for (const part of parts) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  return out;
}

/** Convert one wall-clock time in `timeZone` to an epoch millisecond value. */
function wallToEpoch(year, month, day, hour, minute, timeZone = RESET_ZONE) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = wall;
  for (let i = 0; i < 3; i += 1) {
    const p = partsIn(guess, timeZone);
    const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const offset = asIfUtc - guess;
    guess = wall - offset;
  }
  return guess;
}

/**
 * The next 20:00 New York reset.
 * @param {number} nowMs - epoch milliseconds; defaults to now.
 * @returns {{ at: string, inMinutes: number, zone: string }}
 */
export function nextReset(nowMs = Date.now()) {
  const p = partsIn(nowMs);
  let target = wallToEpoch(p.year, p.month, p.day, RESET_HOUR, 0);
  if (nowMs >= target) {
    const tomorrow = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
    target = wallToEpoch(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), RESET_HOUR, 0);
  }
  return {
    at: new Date(target).toISOString(),
    inMinutes: Math.max(0, Math.round((target - nowMs) / 60000)),
    zone: RESET_ZONE,
  };
}

/**
 * Account floors, headroom, target progress and payout at the current equity.
 *
 * Input (all optional except accountSize and equity):
 *   accountSize, stage ('evaluation' | 'instant'), equity, resetBalance,
 *   drawdownPct, profitTargetPct, dailyLimitPct, dailyLossUsd,
 *   instantDrawdownUsd, profitSplitPct, now.
 */
export function computeStatus(raw = {}) {
  const errors = [];
  const accountSize = num(raw.accountSize, NaN);
  if (!(accountSize > 0)) errors.push('accountSize must be a positive number of USD');
  const stage = raw.stage === 'instant' ? 'instant' : 'evaluation';
  const drawdownPct = clamp(num(raw.drawdownPct, RULESET.defaults.drawdownPct), 0, 100);
  const dailyLimitPct = clamp(num(raw.dailyLimitPct, RULESET.defaults.dailyLimitPct), 0, 100);
  const profitTargetPct = stage === 'instant' ? 0 : clamp(num(raw.profitTargetPct, RULESET.defaults.profitTargetPct), 0, 1000);
  const profitSplitPct = clamp(num(raw.profitSplitPct, RULESET.defaults.profitSplitPct), 0, 100);
  const equity = num(raw.equity, NaN);
  if (!Number.isFinite(equity)) errors.push('equity must be a number of USD');
  const resetBalance = num(raw.resetBalance, accountSize);
  if (!Number.isFinite(resetBalance)) errors.push('resetBalance must be a number of USD');
  const instantDrawdownUsd = num(raw.instantDrawdownUsd, accountSize * (RULESET.defaults.instantDrawdownPct / 100));
  if (errors.length > 0) return { ok: false, errors };

  const staticLossUsd = stage === 'instant' ? clamp(instantDrawdownUsd, 0, accountSize) : accountSize * (drawdownPct / 100);
  const staticFloorUsd = accountSize - staticLossUsd;

  const explicitDailyLoss = num(raw.dailyLossUsd, NaN);
  // Instant accounts carry no daily limit at all: the floor is the fee.
  const dailyLossUsd = stage === 'instant'
    ? 0
    : Number.isFinite(explicitDailyLoss) && explicitDailyLoss > 0
      ? explicitDailyLoss
      : dailyLimitPct > 0
        ? accountSize * (dailyLimitPct / 100)
        : 0;
  const dayFloorUsd = dailyLossUsd > 0 ? resetBalance - dailyLossUsd : null;

  const bindingFloorUsd = dayFloorUsd === null ? staticFloorUsd : Math.max(staticFloorUsd, dayFloorUsd);
  const bindingRule = dayFloorUsd !== null && dayFloorUsd >= staticFloorUsd ? 'daily' : 'static';

  const headroomUsd = equity - bindingFloorUsd;
  const headroomPct = accountSize > 0 ? (headroomUsd / accountSize) * 100 : 0;
  const state = headroomUsd <= 0 ? 'breached' : headroomPct < 0.5 ? 'critical' : headroomPct < 1.5 ? 'tight' : 'healthy';

  const targetUsd = stage === 'instant' ? 0 : accountSize * (profitTargetPct / 100);
  const grossProfitUsd = Math.max(0, equity - accountSize);
  const targetProgressPct = targetUsd > 0 ? clamp((grossProfitUsd / targetUsd) * 100, 0, 1000) : null;
  const targetReached = targetUsd > 0 && grossProfitUsd >= targetUsd;

  const traderShareUsd = grossProfitUsd * (profitSplitPct / 100);
  const suggestedRiskUsd = Math.min(Math.max(0, headroomUsd) * 0.2, accountSize * 0.01);
  const reset = nextReset(num(raw.now, Date.now()));

  const notes = [];
  notes.push('The static floor is set at creation and never trails: profits do not raise it.');
  if (dayFloorUsd !== null) {
    notes.push(`The daily floor uses ${usd(dailyLossUsd)} below the ${usd(resetBalance)} reset balance; it resets at 20:00 ${RESET_ZONE}.`);
    notes.push('The reset balance counts reserved collateral and excludes unrealized PnL, but the floor check uses equity with unrealized PnL included.');
  }
  notes.push('Withdrawals lower the loss floor dollar for dollar.');
  if (stage === 'instant') {
    notes.push('Instant accounts are funded immediately: the fee is the drawdown budget and funded-account bans apply.');
  }
  notes.push(RULESET.breach);

  return {
    ok: true,
    accountSizeUsd: round(accountSize),
    stage,
    equityUsd: round(equity),
    drawdownPct,
    staticLossUsd: round(staticLossUsd),
    staticFloorUsd: round(staticFloorUsd),
    dailyLimitPct: stage === 'instant' ? 0 : dailyLimitPct,
    dailyLossUsd: round(dailyLossUsd),
    resetBalanceUsd: round(resetBalance),
    dayFloorUsd: dayFloorUsd === null ? null : round(dayFloorUsd),
    bindingRule,
    bindingFloorUsd: round(bindingFloorUsd),
    headroomUsd: round(headroomUsd),
    headroomPct: round(headroomPct),
    dailyHeadroomUsd: dayFloorUsd === null ? null : round(equity - dayFloorUsd),
    staticHeadroomUsd: round(equity - staticFloorUsd),
    state,
    profitTargetPct: round(profitTargetPct),
    targetUsd: round(targetUsd),
    targetProgressPct: targetProgressPct === null ? null : round(targetProgressPct),
    targetReached,
    profitSplitPct: round(profitSplitPct),
    grossProfitUsd: round(grossProfitUsd),
    traderShareUsd: round(traderShareUsd),
    suggestedRiskUsd: round(suggestedRiskUsd),
    resetAt: reset.at,
    resetInMinutes: reset.inMinutes,
    resetZone: reset.zone,
    notes,
  };
}

/**
 * Size a trade against the binding floor.
 *
 * Input: every computeStatus field (accountSize, stage, equity, ...) plus
 *   entry, stop, side ('long' | 'short'), riskMode
 *   ('headroom_pct' | 'equity_pct' | 'usd'), riskPct, riskUsd, leverage,
 *   step (optional lot step), symbol, funded, usesApi.
 */
export function computeSize(raw = {}) {
  const status = computeStatus(raw);
  if (!status.ok) return status;

  const errors = [];
  const entry = num(raw.entry, NaN);
  const stop = num(raw.stop, NaN);
  const side = raw.side === 'short' ? 'short' : 'long';
  if (!(entry > 0)) errors.push('entry must be a positive price');
  if (!(stop > 0)) errors.push('stop must be a positive price');
  if (Number.isFinite(entry) && Number.isFinite(stop) && Math.abs(entry - stop) <= Number.EPSILON) {
    errors.push('entry and stop must differ');
  }
  if (errors.length > 0) return { ok: false, errors };

  const perUnitRiskUsd = Math.abs(entry - stop);
  const riskMode = raw.riskMode === 'equity_pct' ? 'equity_pct' : raw.riskMode === 'usd' ? 'usd' : 'headroom_pct';
  const riskPct = Math.max(0, num(raw.riskPct, riskMode === 'equity_pct' ? 0.5 : 20));
  const warnings = [];
  const blocked = status.headroomUsd <= 0;
  const availableUsd = Math.max(0, status.headroomUsd);

  if (blocked) {
    warnings.push('Equity is at or below the binding floor: the account is already breached, so no new size is valid.');
  }

  let riskBudgetUsd;
  if (riskMode === 'usd') riskBudgetUsd = Math.max(0, num(raw.riskUsd, 0));
  else if (riskMode === 'equity_pct') riskBudgetUsd = Math.max(0, status.equityUsd * (riskPct / 100));
  else riskBudgetUsd = availableUsd * (riskPct / 100);

  if (!blocked && riskBudgetUsd > availableUsd) {
    warnings.push(`Requested risk ${usd(riskBudgetUsd)} exceeds the ${usd(availableUsd)} headroom; capped at the headroom so one stop cannot breach the account.`);
    riskBudgetUsd = availableUsd;
  }
  if (blocked) riskBudgetUsd = 0;

  if (side === 'long' && stop >= entry) warnings.push('A long needs its stop below entry; these prices put it above. Check the side or the stop.');
  if (side === 'short' && stop <= entry) warnings.push('A short needs its stop above entry; these prices put it below. Check the side or the stop.');

  const funded = raw.funded === true || status.stage === 'instant';
  const base = baseSymbol(raw.symbol);
  if (funded && (base === 'XRP' || base === 'HYPE')) {
    warnings.push(`${base} is barred on Vest funded accounts: holding it can close the account.`);
  }
  if (funded && raw.usesApi === true) warnings.push('API trading is barred on Vest funded accounts.');

  const rawQty = perUnitRiskUsd > 0 ? riskBudgetUsd / perUnitRiskUsd : 0;
  const step = Math.max(0, num(raw.step, 0));
  const qty = step > 0 ? Math.floor(rawQty / step) * step : rawQty;
  const leverage = clamp(num(raw.leverage, 1), 1, 100);
  const notionalUsd = qty * entry;
  const marginUsd = notionalUsd / leverage;
  const lossAtStopUsd = qty * perUnitRiskUsd;
  const headroomAfterUsd = status.headroomUsd - lossAtStopUsd;

  let failPrice = null;
  if (qty > 0 && status.headroomUsd > 0) {
    failPrice = side === 'long' ? entry - status.headroomUsd / qty : entry + status.headroomUsd / qty;
    if (failPrice <= 0) {
      failPrice = 0;
      warnings.push('The estimated fail price is at or below zero: this size is small enough that price alone cannot reach the floor.');
    }
  }
  if (qty <= 0) warnings.push('The computed size is zero: widen the risk budget or move the stop closer.');
  if (marginUsd > status.equityUsd) warnings.push('Required margin exceeds current equity; the venue would reject or auto-deleverage this position.');
  if (leverage > 20) warnings.push('Leverage above 20x is unusual for Vest accounts; confirm the venue is still offering it before sending the order.');

  const riskShareOfHeadroomPct = availableUsd > 0 ? (lossAtStopUsd / availableUsd) * 100 : null;

  return {
    ok: true,
    stage: status.stage,
    accountSizeUsd: status.accountSizeUsd,
    equityUsd: status.equityUsd,
    bindingRule: status.bindingRule,
    bindingFloorUsd: status.bindingFloorUsd,
    staticFloorUsd: status.staticFloorUsd,
    dayFloorUsd: status.dayFloorUsd,
    headroomBeforeUsd: status.headroomUsd,
    headroomAfterUsd: round(headroomAfterUsd),
    headroomPct: status.headroomPct,
    state: status.state,
    symbol: raw.symbol === undefined ? null : String(raw.symbol),
    side,
    entry: round(entry, 8),
    stop: round(stop, 8),
    perUnitRiskUsd: round(perUnitRiskUsd, 8),
    riskMode,
    riskPct: round(riskPct, 4),
    riskBudgetUsd: round(riskBudgetUsd),
    riskShareOfHeadroomPct: riskShareOfHeadroomPct === null ? null : round(riskShareOfHeadroomPct),
    qty: round(qty, 8),
    notionalUsd: round(notionalUsd),
    leverage: round(leverage, 2),
    marginUsd: round(marginUsd),
    lossAtStopUsd: round(lossAtStopUsd),
    failPrice: failPrice === null ? null : round(failPrice, 8),
    failMovePct: failPrice === null || entry <= 0 ? null : round((Math.abs(entry - failPrice) / entry) * 100, 3),
    blocked,
    warnings,
  };
}

/**
 * Payout and progress math.
 *
 * Input: accountSize, equity, stage, profitSplitPct, profitTargetPct,
 *   withdrawalsUsd.
 */
export function computePayout(raw = {}) {
  const status = computeStatus(raw);
  if (!status.ok) return status;
  const withdrawalsUsd = Math.max(0, num(raw.withdrawalsUsd, 0));

  const remainingToTargetUsd = status.targetUsd > 0 ? Math.max(0, status.targetUsd - status.grossProfitUsd) : null;
  const projectedTraderAtTargetUsd = status.targetUsd > 0 ? status.targetUsd * (status.profitSplitPct / 100) : null;

  const notes = [
    `At the ${status.profitSplitPct}% split the trader keeps ${usd(status.traderShareUsd)} of the ${usd(status.grossProfitUsd)} gross profit at current equity.`,
    'Payouts are paid from realized profit; fees are not part of the trading balance.',
  ];
  if (withdrawalsUsd > 0) {
    notes.push(`A withdrawal of ${usd(withdrawalsUsd)} lowers the static floor to ${usd(status.staticFloorUsd - withdrawalsUsd)} dollar for dollar, so it also shrinks the remaining cushion.`);
  }

  return {
    ok: true,
    accountSizeUsd: status.accountSizeUsd,
    stage: status.stage,
    equityUsd: status.equityUsd,
    profitSplitPct: status.profitSplitPct,
    grossProfitUsd: status.grossProfitUsd,
    traderShareUsd: status.traderShareUsd,
    firmShareUsd: round(status.grossProfitUsd - status.traderShareUsd),
    targetUsd: status.targetUsd,
    targetProgressPct: status.targetProgressPct,
    targetReached: status.targetReached,
    remainingToTargetUsd: remainingToTargetUsd === null ? null : round(remainingToTargetUsd),
    projectedTraderAtTargetUsd: projectedTraderAtTargetUsd === null ? null : round(projectedTraderAtTargetUsd),
    withdrawalsUsd: round(withdrawalsUsd),
    adjustedStaticFloorUsd: round(status.staticFloorUsd - withdrawalsUsd),
    notes,
  };
}

/**
 * Pre-trade checks against the rules that close Vest accounts.
 *
 * Input: funded (bool), symbol, usesApi (bool), oppositeExposure (bool),
 *   vpn (bool), fundedAccounts (int), evaluations (int), dailyLimitPct,
 *   stage.
 */
export function checkRules(raw = {}) {
  const funded = raw.funded === true || raw.stage === 'instant';
  const base = baseSymbol(raw.symbol);
  const violations = [];
  const warnings = [];

  if (funded && (base === 'XRP' || base === 'HYPE')) {
    violations.push({ code: 'banned-symbol', message: `${base} is barred on Vest funded accounts.` });
  }
  if (funded && raw.usesApi === true) {
    violations.push({ code: 'api-funded', message: 'API trading is barred on Vest funded accounts.' });
  }
  if (raw.oppositeExposure === true) {
    violations.push({ code: 'opposite-accounts', message: 'Opposite positions across your own Vest accounts are prohibited.' });
  }
  if (raw.vpn === true) {
    violations.push({ code: 'vpn', message: 'Using a VPN to circumvent Vest restrictions is itself a breach.' });
  }
  const fundedAccounts = num(raw.fundedAccounts, 0);
  const evaluations = num(raw.evaluations, 0);
  if (fundedAccounts > 10) violations.push({ code: 'funded-cap', message: `${fundedAccounts} funded accounts exceeds the cap of 10 live funded accounts.` });
  if (evaluations > 100) violations.push({ code: 'evaluation-cap', message: `${evaluations} evaluations exceeds the cap of 100 evaluation accounts.` });

  const dailyLimitPct = num(raw.dailyLimitPct, 0);
  if (!funded && dailyLimitPct <= 0) {
    warnings.push('No daily loss limit is configured: only the static floor protects the account intraday.');
  }
  if (funded && !['XRP', 'HYPE'].includes(base) && base !== '') {
    warnings.push(`${base} is not on the published funded-account ban list; the list can change, so confirm before trading.`);
  }
  warnings.push(`Rulebook checked ${RULESET.asOf}; Vest has changed rules without a changelog.`);

  return {
    ok: violations.length === 0,
    funded,
    symbol: raw.symbol === undefined ? null : String(raw.symbol),
    baseSymbol: base || null,
    violations,
    warnings,
    ruleset: {
      asOf: RULESET.asOf,
      bans: RULESET.funded.bans,
      caps: RULESET.funded.caps,
      conduct: RULESET.funded.conduct,
      breach: RULESET.breach,
      caveat: RULESET.caveat,
    },
  };
}
