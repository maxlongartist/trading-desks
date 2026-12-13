# Trading Desks

Two browser extensions and a standalone risk calculator for monitoring trading accounts.

| Component | Engineering focus |
| --- | --- |
| [Vest Eval Desk](vest-eval) | Account selection, order presets, liquidation overlays, economic calendar and alerts |
| [Lighter Stop Desk](lighter-stops) | Breakeven and trailing stop controls using the native position editor on Lighter and Robinhood Chain |
| [Vest Guard](vest-guard/rules.js) | Drawdown floors, reset times, payout calculations and position sizing |

## Offline checks

Run `npm test` with Node.js 22. No dependencies are required. The [rule tests](test/rules.test.mjs) exercise synthetic accounts, including a case where the daily floor binds before the static drawdown floor. The [manifest tests](test/manifests.test.mjs) check packaged assets and extension identity settings.

## Review before use

**Lighter Stop Desk can submit real stop changes through a signed-in tab.** Review [the editor logic](lighter-stops/native-stops.js) before use. A layout change, stale price or extra confirmation can interrupt the process. The offline tests do not verify live order behavior. Use a separate test profile without funded accounts.

Vest Eval Desk reads account information on the active page and can modify order inputs. Its [worker](vest-eval/worker.js) restricts local extension storage to trusted contexts. Optional service keys are stored locally and sent to the relevant data provider. Browser storage is not a credential vault. No keys are bundled.

These are independent source snapshots. Platform rules and account terms can change. Vest Guard contains the calculation module only, without the local agent runtime.
