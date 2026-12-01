# Architecture

Moneta is a local app: one Node process serves one HTML page and a small JSON API, and keeps the user's data in a folder on their own PC.

## Pieces

| Piece | File | Role |
|---|---|---|
| Server | `server.js` | HTTP server (built-in `http`, no framework), API routes, broker clients, caches, assistant |
| Calculations | `lib/calc.js` | Pure functions: `xirr()`, `benchmarkValue()`, `estimateDividends()`, `dividendTax()`, `pprCap()`, `pprDeductionLeft()`, `projectGrowth()`, `ymShift()`. Unit tested in `test/calc.test.js` |
| Page | `public/index.html` | The whole interface (HTML, CSS and script in one file). Chart.js loads from a CDN |
| Ticker data | `tickers.json` | Sector, dividend months, logo domain and short name for common tickers |
| Validation | `scripts/validar.mjs`, `scripts/validar-hook.mjs` | Playwright check of every page (see [team.md](team.md)) |

Run with `npm start` (or `iniciar.bat` on Windows). Node 20 or later. The only runtime dependency is `@anthropic-ai/sdk`.

## Security boundary

- The server listens on `127.0.0.1` only, port `3210` (override with `PORT`).
- Every request must have a `Host` of `localhost` or `127.0.0.1`, and any `Origin` must be a localhost URL. This blocks DNS rebinding and cross-site requests.
- API keys never reach the browser: `publicState()` sends only the last 4 characters (`hint`).
- Broker keys are read-only keys.

## Page

The page is a single-page app with 7 views, switched by the hash in the URL:

| Hash | Label in the nav | Main content |
|---|---|---|
| `#visao` | Visão | Net worth, distribution, evolution, PPR, Trading 212, dividends summary |
| `#investimentos` | Investir | Positions from both brokers, "Rentabilidade real" card, dividend calendar |
| `#impostos` | Impostos | IRS estimate for investments (Anexo J) |
| `#poupanca` | Poupança | Manual assets: accounts, PPR, debts and others |
| `#objetivos` | Metas | Goals and how free cash is split between them |
| `#assistente` | Assistente | Chat with Claude or Gemini |
| `#recursos` | Recursos | Saved links and notes |

The page loads `/api/state` (stored data) and `/api/summary` (live totals), then the heavier routes (`/api/returns`, `/api/dividends`, `/api/tax/estimate`) when their section needs them.

## Data folder

User data lives outside the code folder, because the code folder may be in OneDrive or a git repository.

| OS | Default folder |
|---|---|
| Windows | `%APPDATA%\Moneta` |
| macOS | `~/Library/Application Support/Moneta` |
| Linux | `$XDG_DATA_HOME/moneta` or `~/.local/share/moneta` |

`MONETA_DATA` points to another folder. Older versions stored data in `./data`; on first start the server copies it once and leaves the old folder in place. Files are listed in [data.md](data.md).

## External services

Only these leave the PC, and only from the server:

| Service | Used for | Sent | Cache |
|---|---|---|---|
| Trading 212 API (`live` or `demo`) | Account, cash, portfolio, instruments, history | The user's read-only key | 30 s portfolio, 24 h instruments, 6 h history |
| Interactive Brokers Flex Web Service | Daily statement | Flex token and report ID | 6 h, retry after a failure every 15 min |
| frankfurter.app (ECB rates) | Currency conversion | Nothing personal | 1 h in memory |
| Yahoo Finance chart API | Daily prices of VWCE.DE and SXR8.DE | Only the public symbol | 12 h |
| Wikimedia Commons, Google and DuckDuckGo favicons | Company logos | The company domain or file name | On disk, forever (per `LOGO_VERSION`) |
| Anthropic or Google Gemini | Assistant answers | The conversation and tool results built by the server, never the keys | None |

## Flow of a summary

1. `summary()` calls `getBroker()` (Trading 212) and `getIbkr()` (IBKR) in parallel, and `enrich()` on the manual assets (PPR value = units × unit price).
2. Free cash in each broker counts as "Dinheiro livre"; invested money is split by position type (Ações, ETFs, others).
3. It saves a daily snapshot in `history` (replacing today's) and records each goal's value, then returns the totals.

Why a snapshot per day: the "Evolução" chart is built from these snapshots only; there is no reconstruction of the past (see [decisions.md](decisions.md)).

## Assistant

`assistantChat()` runs a local agent loop (`agentLoop()`, at most 8 tool rounds) with either Claude (official SDK) or Gemini (REST). The model gets read tools (`get_overview`, `get_positions`, `get_history`, `get_dividends`, `get_ppr`, `get_tax_year`) and calculation tools (`calc_dividend_tax`, `calc_ppr_deduction_left`, `project_growth`). The provider is the last one chosen that has a key (`aiProvider()`). Answers stream to the page.
