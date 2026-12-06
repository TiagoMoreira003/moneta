# Decisions

Settled questions, newest first. Before reopening one, read why it was decided. Add new entries at the top.

## 2026-12-01: Real return uses money-weighted IRR

- **Decision:** the "Rentabilidade real" card shows an annual money-weighted return (IRR/TIR), computed by `calc.xirr()`.
- **Why:** it accounts for when each euro went in, so it answers "how did my money do". It only needs the cash flows the Trading 212 history already gives.
- **Rejected:** time-weighted return (TWR). It needs the account value on every flow date, which needs daily history Moneta does not have. Revisit when daily history exists.
- **Asked by:** project owner.

## 2026-12-01: Benchmarks VWCE and SXR8 from Yahoo, cached 12 h

- **Decision:** compare with VWCE.DE (world) and SXR8.DE (S&P 500), daily prices from the Yahoo Finance chart API, cached 12 hours in `indices-cache.json`.
- **Why:** both are accumulating ETFs quoted in euros on Xetra, so there is no currency conversion and no dividends to reinvest by hand. Only the public symbol leaves the PC.
- **Asked by:** project owner.

## 2026-12-01: Two return views

- **Decision:** "whole account" (deposits against today's value, idle cash and interest included) and "invested only" (buys, sells and dividends, idle cash left out), each compared with the index.
- **Why:** idle cash drags the account return down; the second view shows how the picks themselves did.
- **Asked by:** project owner.

## 2026-12-01: IBKR left out of returns and dividends

- **Decision:** real return and the dividend calendar use Trading 212 only. IBKR counts in net worth and positions.
- **Why:** the IBKR Flex report rarely covers the full history, so a return or calendar from it would be wrong without saying so.
- **Asked by:** project owner.

## 2026-12-01: Dividend estimate

- **Decision:** expected dividend = latest net amount per share × shares held today, repeated one year after each payment in the last 12 months (`calc.estimateDividends()`). The net amount is the main value; gross and withheld are details. Tickers with no recent payment get the months from `tickers.json` with no amount.
- **Why:** simple, explainable, and uses data already cached. Net is what reaches the account.
- **Asked by:** project owner.

## 2026-12-01: Dividend calendar placement

- **Decision:** the calendar lives in Investimentos; the overview dividends card shows a summary (received, expected, next 3 payments) with a link to it. No new nav tab.
- **Why:** the nav already has 7 items.
- **Asked by:** project owner.

## 2026-12-01: No history reconstruction

- **Decision:** the "Evolução" chart uses only the daily snapshots saved by `summary()`. Rebuilding past net worth from broker history was dropped.
- **Why:** new users start saving correct snapshots from day one; a reconstruction would be complex and approximate.
- **Asked by:** project owner.

## 2026-12-01: Evolução redesign rejected for now

- **Decision:** a redesign of the "Evolução" card was tried and not merged.
- **Why:** rejected by the project owner for now. Reopen only with a new proposal.

## 2026-12-01: Team workflow and language

- **Decision:** server code by node-developer, UI code by ui-ux-designer, docs by documentation, and the validador runs before any change is called finished. Repository text (code comments aside, docs, commits, PRs) is in English with Conventional Commits; the interface is in European Portuguese.
- **Why:** one owner per area keeps conceptual integrity; English keeps the repo readable to any contributor, while the users are in Portugal.
- **Asked by:** project owner. Details in [team.md](team.md).

## Earlier decisions

Design decisions (dark theme, Manrope, card grid, pill navigation, colours) are recorded in [../DESIGN.md](../DESIGN.md) and [../rule.md](../rule.md).
