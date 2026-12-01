# Data and caches

Everything lives in the data folder (see [architecture.md](architecture.md)). Examples are fictitious.

## Files

| File | Content | Lifetime |
|---|---|---|
| `patrimonio.json` | The user's data (below) | Permanent |
| `historico-cache.json` | Trading 212 history (orders, dividends, transactions) | 6 h, and `HIST_VERSION` |
| `ibkr-cache.json` | Last IBKR Flex statement | 6 h |
| `instrumentos-cache.json` | Trading 212 instrument list (name, short name, currency, ISIN) | 24 h |
| `indices-cache.json` | Daily prices of the benchmark ETFs | 12 h per symbol |
| `logos/` | Logo images, `<SHORT>.<LOGO_VERSION>.img` | Until `LOGO_VERSION` changes |
| `tickers.json` (optional) | The user's own ticker entries; they override the repo's `tickers.json` | Read at start |

`patrimonio.json` is written atomically by `save()` (write a `.tmp`, then rename) so a crash never leaves half a file.

## patrimonio.json

```json
{
  "settings": { "t212": { "key": "", "secret": "", "env": "live", "currency": "EUR" }, "birthYear": 1990, "birthDate": "1990-05-01", "aiProvider": "anthropic" },
  "keys": [{ "id": "k1", "platform": "trading212", "label": "Conta", "env": "live", "key": "…", "secret": "…", "createdAt": "…", "updatedAt": "…", "summary": {} }],
  "activeKeys": { "trading212": "k1" },
  "assets": [{ "id": "a1", "type": "ppr", "name": "PPR Exemplo", "entity": "Banco X", "movements": [{ "id": "m1", "date": "2026-01-10", "amount": 100, "units": 12.3, "price": 8.13 }], "unitPrice": 8.4, "unitPriceDate": "2026-11-30", "priceHistory": [] }],
  "history": [{ "date": "2026-11-30", "net": 24800, "assets": 26800, "liabilities": 2000, "byCat": { "acoes": 12000 } }],
  "goals": [{ "id": "g1", "name": "Casa", "kind": "casa", "target": 20000, "saved": 0, "monthly": 300, "deadline": "2028-06", "primary": true, "alloc": { "t212": 500 }, "hist": [{ "d": "2026-11-30", "v": 500 }], "log": [{ "at": "…", "t": "Objetivo criado com 500,00 €" }] }],
  "resources": [{ "id": "r1", "title": "Guia do IRS", "url": "https://example.com", "category": "Impostos", "note": "" }],
  "sectors": { "AAA_US_EQ": "Tecnologia" },
  "tax": { "2026": { "interestRate": 2.5 } }
}
```

Notes:

- **Asset types** (`type`): `ppr`, `conta`, `investimento`, `privateequity`, `cripto`, `imovel`, `outro`, `divida`. Only `divida` counts as a liability.
- **PPR and funds:** with `movements`, the value is units × `unitPrice` (`enrich()`); without a price it falls back to the money invested. Without movements, the manual `value`, `contribYear` and `contribTotal` are used.
- **history:** one snapshot per day, written by `summary()`; today's is replaced on each call. This is the only source of the "Evolução" chart.
- **Goal sources** (`alloc` keys): `t212` (Trading 212 free cash), `ibkr`, and `a:<assetId>` (an account in Poupança). Investments are never a source. `hist` keeps at most 1500 daily points.
- **settings.t212** is the legacy single key. Current keys live in `keys` and `activeKeys`; `activeKey()` falls back to the first key of a platform.

## Trading 212 history cache

`getHistory()` reads three endpoints with every page (50 per page) and keeps only what the app uses:

| Kind | Scope needed | Kept |
|---|---|---|
| orders | `history:orders` | Filled BUY and SELL trades: date, ticker, qty, price, value in EUR, realised P/L, fees |
| dividends | `history:dividends` | Date, ticker, net amount, EUR amount, quantity, gross per share, ISIN |
| transactions | `history:transactions` | Interest (`INTEREST_ON_FREE_CASH`, `LENDING_INTEREST`) and cash flows (`DEPOSIT`, `WITHDRAW`, `TRANSFER`) |

Shape: `{ v, at, keyId, missing: [scopes], errors: [messages], orders, dividends, transactions }`.

**Re-read triggers:** the cache is used only if `v === HIST_VERSION`, `keyId` is the active key, and it is under 6 hours old. Otherwise, or with `refresh=1`, it is read again. If one kind fails, the previous data for that kind is kept and the scope goes into `missing` (on 403) or the message into `errors`.

Why 6 hours: the history endpoints allow about 20 requests per minute, and a full read can take a minute. On HTTP 429 the reader waits for the reset and retries the same page.

**HIST_VERSION history:**

| Version | Change |
|---|---|
| 2 | Sales only (old caches get `side: "SELL"` added when reused) |
| 3 | Also buys, deposits, withdrawals and transfers, for the real return (0.2.0) |

Bump `HIST_VERSION` whenever what is kept changes, so every user reads the history again once.

## Other caches

- **Trading 212 portfolio:** in memory, 30 seconds. The account currency is stored in `settings.t212.currency` because the account info endpoint has a tight limit.
- **IBKR:** 6 h. After a failure the server waits 15 minutes before retrying and serves the old statement marked `stale`. With a cached statement it answers at once and refreshes in the background. Why: each Flex report takes seconds to prepare and IBKR limits requests.
- **Exchange rates:** in memory, 1 hour. `GBX` is treated as GBP / 100.
- **Benchmark prices:** 12 hours; on failure the old prices are used.
- **Changing or deleting a broker key** calls `resetBroker()`, which clears the portfolio, instruments, history and IBKR caches.
