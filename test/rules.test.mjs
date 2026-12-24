import assert from 'node:assert/strict'
import test from 'node:test'

import { checkRules, computePayout, computeSize, computeStatus, nextReset, baseSymbol, RULESET } from '../vest-guard/rules.js'

const NOW = Date.parse('2026-11-02T22:00:00Z') // 17:00 in New York (EST)

test('25K evaluation with a 4% daily limit: the daily floor binds', () => {
  const status = computeStatus({ accountSize: 25000, equity: 25000, dailyLimitPct: 4, drawdownPct: 6, now: NOW })
  assert.equal(status.ok, true)
  assert.equal(status.staticFloorUsd, 23500)
  assert.equal(status.dayFloorUsd, 24000)
  assert.equal(status.bindingRule, 'daily')
  assert.equal(status.bindingFloorUsd, 24000)
  assert.equal(status.headroomUsd, 1000)
  assert.equal(status.headroomPct, 4)
  assert.equal(status.state, 'healthy')
})

test('the daily floor follows the reset balance, the check follows equity', () => {
  const status = computeStatus({
    accountSize: 25000,
    equity: 25600,
    resetBalance: 25500,
    dailyLimitPct: 4,
    now: NOW,
  })
  assert.equal(status.dayFloorUsd, 24500)
  assert.equal(status.headroomUsd, 1100)
  assert.equal(status.staticHeadroomUsd, 2100)
  assert.equal(status.grossProfitUsd, 600)
  assert.equal(status.targetProgressPct, 24)
})

test('no daily limit: only the static floor protects the account', () => {
  const status = computeStatus({ accountSize: 10000, equity: 9400, dailyLimitPct: 0, now: NOW })
  assert.equal(status.dayFloorUsd, null)
  assert.equal(status.bindingRule, 'static')
  assert.equal(status.bindingFloorUsd, 9400)
  assert.equal(status.headroomUsd, 0)
  assert.equal(status.state, 'breached')
})

test('instant accounts use the fee as the drawdown budget and have no target', () => {
  const status = computeStatus({ accountSize: 500, stage: 'instant', equity: 500, dailyLimitPct: 4, now: NOW })
  assert.equal(status.staticFloorUsd, 480)
  assert.equal(status.dayFloorUsd, null)
  assert.equal(status.targetUsd, 0)
  assert.equal(status.targetProgressPct, null)
  assert.equal(status.bindingRule, 'static')
})

test('sizing risks a share of the headroom and prices the fail point', () => {
  const sized = computeSize({
    accountSize: 25000,
    equity: 25000,
    dailyLimitPct: 4,
    entry: 100,
    stop: 99,
    riskMode: 'headroom_pct',
    riskPct: 20,
    leverage: 5,
    now: NOW,
  })
  assert.equal(sized.ok, true)
  assert.equal(sized.riskBudgetUsd, 200)
  assert.equal(sized.qty, 200)
  assert.equal(sized.notionalUsd, 20000)
  assert.equal(sized.marginUsd, 4000)
  assert.equal(sized.lossAtStopUsd, 200)
  assert.equal(sized.headroomAfterUsd, 800)
  assert.equal(sized.failPrice, 95)
  assert.equal(sized.failMovePct, 5)
})

test('sizing a short prices the fail point above entry', () => {
  const sized = computeSize({
    accountSize: 10000,
    equity: 10000,
    drawdownPct: 6,
    side: 'short',
    entry: 2000,
    stop: 2020,
    riskMode: 'usd',
    riskUsd: 120,
    leverage: 10,
    now: NOW,
  })
  assert.equal(sized.qty, 6)
  assert.equal(sized.notionalUsd, 12000)
  assert.equal(sized.failPrice, 2100)
  assert.equal(sized.headroomAfterUsd, 480)
})

test('sizing caps a risk budget that would breach on one stop', () => {
  const sized = computeSize({
    accountSize: 10000,
    equity: 9500,
    drawdownPct: 6,
    entry: 50,
    stop: 49,
    riskMode: 'usd',
    riskUsd: 5000,
    now: NOW,
  })
  assert.equal(sized.headroomBeforeUsd, 100)
  assert.equal(sized.riskBudgetUsd, 100)
  assert.match(sized.warnings.join(' '), /capped at the headroom/)
})

test('a negative risk percentage cannot produce a negative size', () => {
  const sized = computeSize({
    accountSize: 10000,
    equity: 10000,
    entry: 100,
    stop: 99,
    riskMode: 'headroom_pct',
    riskPct: -10,
    now: NOW,
  })
  assert.equal(sized.ok, true)
  assert.equal(sized.riskPct, 0)
  assert.equal(sized.riskBudgetUsd, 0)
  assert.equal(sized.qty, 0)
  assert.equal(sized.notionalUsd, 0)
  assert.equal(sized.headroomAfterUsd, 600)
})

test('sizing refuses a zero-distance stop', () => {
  const sized = computeSize({ accountSize: 10000, equity: 10000, entry: 50, stop: 50, now: NOW })
  assert.equal(sized.ok, false)
  assert.match(sized.errors.join(' '), /must differ/)
})

test('funded-account bans surface as warnings', () => {
  const sized = computeSize({
    accountSize: 10000,
    equity: 10000,
    stage: 'instant',
    entry: 3,
    stop: 2.9,
    symbol: 'HYPE',
    riskUsd: 100,
    riskMode: 'usd',
    now: NOW,
  })
  assert.match(sized.warnings.join(' '), /HYPE is barred/)
})

test('payout applies the configured split and shows what a withdrawal does', () => {
  const payout = computePayout({
    accountSize: 25000,
    equity: 26500,
    profitSplitPct: 90,
    withdrawalsUsd: 500,
    now: NOW,
  })
  assert.equal(payout.grossProfitUsd, 1500)
  assert.equal(payout.traderShareUsd, 1350)
  assert.equal(payout.firmShareUsd, 150)
  assert.equal(payout.targetProgressPct, 60)
  assert.equal(payout.remainingToTargetUsd, 1000)
  assert.equal(payout.projectedTraderAtTargetUsd, 2250)
  assert.equal(payout.adjustedStaticFloorUsd, 23000)
})

test('the reset is 20:00 New York and crosses midnight correctly', () => {
  const before = nextReset(NOW) // 17:00 New York
  assert.equal(before.at, '2026-11-03T01:00:00.000Z')
  assert.equal(before.inMinutes, 180)

  const after = nextReset(Date.parse('2026-11-03T01:30:00Z')) // 20:30 New York
  assert.equal(after.at, '2026-11-04T01:00:00.000Z')
})

test('the reset honours both sides of the DST switch', () => {
  // 2026-11-01 is the US fall-back day: 20:00 New York is UTC-5.
  assert.equal(nextReset(Date.parse('2026-11-01T12:00:00Z')).at, '2026-11-02T01:00:00.000Z')
  // 2026-03-08 is the spring-forward day: 20:00 New York is UTC-4.
  assert.equal(nextReset(Date.parse('2026-03-08T12:00:00Z')).at, '2026-03-09T00:00:00.000Z')
})

test('base symbols strip quote suffixes', () => {
  assert.equal(baseSymbol('xrp-usdt'), 'XRP')
  assert.equal(baseSymbol('HYPEUSD'), 'HYPE')
  assert.equal(baseSymbol('BTCUSDT'), 'BTC')
  assert.equal(baseSymbol('SPX'), 'SPX')
})

test('base symbols strip stacked quote and contract suffixes', () => {
  assert.equal(baseSymbol('BTC-USDT-PERP'), 'BTC')
  assert.equal(baseSymbol('HYPE-USD-PERP'), 'HYPE')
  assert.equal(baseSymbol('XRP-USDT-PERP'), 'XRP')
  assert.equal(baseSymbol('USDT'), 'USDT')
  assert.equal(baseSymbol('PERP'), 'PERP')
  assert.equal(checkRules({ funded: true, symbol: 'XRP-USDT-PERP' }).ok, false)
})

test('rule checks block funded-account violations and pass clean setups', () => {
  const blocked = checkRules({ funded: true, symbol: 'XRP', usesApi: true, fundedAccounts: 11 })
  assert.equal(blocked.ok, false)
  assert.deepEqual(blocked.violations.map((violation) => violation.code).sort(), ['api-funded', 'banned-symbol', 'funded-cap'])

  const clean = checkRules({ funded: false, symbol: 'BTC', dailyLimitPct: 4 })
  assert.equal(clean.ok, true)
  assert.equal(clean.violations.length, 0)
})

test('the rulebook carries its date and sources', () => {
  assert.equal(RULESET.asOf, '2026-11-02')
  assert.ok(RULESET.funded.bans.includes('HYPE'))
  assert.match(RULESET.caveat, /changelog/)
})
