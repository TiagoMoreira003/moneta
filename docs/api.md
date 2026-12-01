# API

All routes live in `server.js` (the request handler at the end of the file). JSON in, JSON out, unless noted. Amounts are in euros. All examples use fictitious values.

## Common rules

- Only `localhost` / `127.0.0.1` hosts and origins are accepted; anything else gets `403`.
- Errors have the shape `{ "error": "message in Portuguese" }`. Codes: `400` bad input, `404` not found, `502` an external service failed, `500` unexpected.
- Request bodies are limited to about 1 MB.
- Most write routes answer with the full **state** (same as `GET /api/state`), so the page can redraw without a second request.
- `refresh=1` on the heavy GET routes forces a new read of the Trading 212 history (otherwise cached 6 h).

## Route index

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/state` | Stored data, safe for the browser |
| GET | `/api/summary` | Live totals and daily snapshot |
| POST | `/api/broker/refresh` | Re-read Trading 212 now, return the summary |
| POST | `/api/assets` | Create or update a manual asset |
| DELETE | `/api/assets/:id` | Delete an asset |
| POST | `/api/assets/:id/movements` | Add a contribution to a PPR or fund |
| DELETE | `/api/assets/:id/movements/:mid` | Delete a contribution |
| POST | `/api/assets/:id/price` | Set the unit price (valor da UP) |
| POST | `/api/sectors` | Override the sector of a ticker |
| GET | `/api/tax/estimate` | IRS estimate for one year |
| POST | `/api/tax` | Save manual tax figures for a year |
| GET | `/api/returns` | Real return (IRR) and index comparison |
| GET | `/api/dividends` | Dividend calendar |
| POST | `/api/assistant/chat` | Assistant conversation (streamed) |
| GET | `/api/logo/:short` | Company logo image |
| POST | `/api/connections/test` | Test broker credentials |
| POST | `/api/connections` | Save a tested broker connection |
| POST | `/api/keys` | Add an API key |
| POST | `/api/keys/:id` | Edit a key |
| POST | `/api/keys/:id/activate` | Make a key the one in use |
| DELETE | `/api/keys/:id` | Delete a key |
| POST | `/api/goals` | Create or update a goal |
| POST | `/api/goals/alloc` | Split free cash across several goals |
| DELETE | `/api/goals/:id` | Delete a goal |
| POST | `/api/resources` | Create or update a resource |
| DELETE | `/api/resources/:id` | Delete a resource |
| POST | `/api/settings` | Birth date, legacy Trading 212 key |

Any other GET serves a file from `public/` (`/` is `index.html`), with `Cache-Control: no-cache` so the browser always checks for a new version.

## State and summary

### GET /api/state

Built by `publicState()`. Keys are reduced to a hint.

```json
{
  "assets": [{ "id": "a1", "type": "ppr", "name": "PPR Exemplo", "value": 1200, "computed": true, "units": 150.2 }],
  "resources": [], "goals": [],
  "platforms": { "trading212": "Trading 212", "ibkr": "Interactive Brokers", "anthropic": "Anthropic (Claude)", "gemini": "Google Gemini" },
  "keys": [{ "id": "k1", "platform": "trading212", "label": "Conta", "env": "live", "hint": "••••ab12", "hasSecret": true, "active": true, "summary": null }],
  "brokers": ["trading212", "ibkr"], "aiProviders": ["anthropic", "gemini"], "aiProvider": "anthropic",
  "settings": { "birthYear": 1990, "birthDate": null, "tax": {}, "t212": { "env": "live", "configured": true, "keyHint": "••••ab12", "hasSecret": true } }
}
```

### GET /api/summary

Built by `summary()`. Side effect: saves today's snapshot in `history` and today's goal values.

```json
{
  "currency": "EUR", "net": 25000, "assetsTotal": 27000, "liabilities": 2000,
  "byCat": { "ppr": 1200, "conta": 8000, "acoes": 12000, "etf": 5300, "emergencia": 500 },
  "broker": { "currency": "EUR", "totalEUR": 17800, "freeEUR": 500, "positions": [] },
  "ibkr": null,
  "history": [{ "date": "2026-11-30", "net": 24800, "assets": 26800, "liabilities": 2000, "byCat": {} }]
}
```

`broker` / `ibkr` are `null` when not configured, or `{ "error": "..." }` when the read failed. With an older cached value they carry `"stale": true` and the `error`.

## Manual assets

- `POST /api/assets` body: `type` and `name` required; optional `id` (update), `entity`, `value`, `notes`, `contribYear`, `contribTotal`, `rate`, `fundClass`, `unitPrice`, `unitPriceDate`. Returns state.
- `POST /api/assets/:id/movements` body: `{ "date": "2026-03-15", "amount": 100, "units": 12.5 }` or `price` instead of `units` (units = amount / price). `400` on bad date, amount or units.
- `POST /api/assets/:id/price` body: `{ "price": 8.12, "date": "2026-11-30" }`. Also appends to `priceHistory`.

## Investments

### GET /api/returns?bench=world|sp500&refresh=1

Built by `returnsEstimate()`. Trading 212 only. `bench` defaults to `world`.

```json
{
  "configured": true, "since": "2024-02-01", "days": 1034, "count": 18,
  "deposited": 10000, "withdrawn": 500, "netIn": 9500, "value": 11200, "gain": 1700, "irr": 0.072,
  "benchmark": { "id": "world", "name": "Mundo (VWCE)", "options": [{ "id": "world", "name": "Mundo (VWCE)" }, { "id": "sp500", "name": "S&P 500 (SXR8)" }],
    "value": 11500, "gain": 2000, "irr": 0.085, "priceDate": "2026-11-28", "startsLate": false },
  "invested": { "since": "2024-02-03", "count": 40, "bought": 9800, "sold": 600, "dividends": 150, "positionsValue": 10700, "gain": 1650, "irr": 0.075,
    "benchmark": { "value": 11000, "gain": 1800, "irr": 0.081 } }
}
```

Other shapes: `{ "configured": false }` (no key); `{ "configured": true, "missing": ["history:transactions"] }` (key lacks the scope); `{ "configured": true, "empty": true }` (no deposits); `invested` is `null` with no buys or `{ "missing": ["history:orders"] }`. If index prices fail, `benchmark` has `error` instead of the values. `irr` values are fractions (0.072 = 7.2 %) or `null` when there is no solution.

### GET /api/dividends?refresh=1

Built by `dividendsCalendar()`. Trading 212 only.

```json
{
  "configured": true, "missing": [], "fetchedAt": 1764590000000,
  "received12": 320.5, "expected12": 340.1, "unknownCount": 1,
  "past": [{ "ym": "2025-12", "net": 22.1, "items": [{ "date": "2025-12-11", "ticker": "AAA_US_EQ", "short": "AAA", "name": "Alpha Tech", "net": 22.1, "gross": 26, "withheld": 3.9 }] }],
  "next": [{ "ym": "2026-12", "received": 10, "expected": 25.3, "items": [{ "ticker": "AAA_US_EQ", "short": "AAA", "name": "Alpha Tech", "net": 25.3, "gross": 29.8, "withheld": 4.5, "estimated": true }] }],
  "upcoming": [{ "ym": "2026-12", "ticker": "AAA_US_EQ", "net": 25.3, "estimated": true }]
}
```

`past` and `next` always have 12 months. An estimate with `net: null` comes from the months in `tickers.json` when there is no recent payment. `missing: ["history:dividends"]` when the key lacks that scope.

### GET /api/tax/estimate?year=2026&refresh=1

Built by `taxEstimate()`. Returns `sales` (gains, losses, net, fees, tax at 28 %, up to 40 sales), `dividends` (gross, net, withheld, credit, tax, `ptGross`) and `interest` (received, tax). Plus `missing` and `errors` from the history read.

### POST /api/tax

Body: `{ "year": "2026", "interestRate": 2.5, "dividendsGross": 100 }`. Accepted fields: `interestRate`, `interestReceived`, `dividendsGross`, `dividendsWithheld`, `gains`, `losses`; empty string or `null` clears a field. Returns `{ "ok": true, "tax": {...} }`.

### POST /api/sectors

Body: `{ "ticker": "AAA_US_EQ", "sector": "Tecnologia" }`. Empty `sector` removes the override. Returns `{ "ok": true }`.

### GET /api/logo/:short

Returns the image bytes (cached by the browser for 7 days) or `404` when no sharp logo exists; the page then shows the ticker.

## Connections and keys

- `POST /api/connections/test` body: `{ "platform": "trading212"|"ibkr", "key": "...", "secret": "...", "env": "live"|"demo" }`. For IBKR, `key` is the Flex token and `secret` the report ID. Returns `{ "ok": true, "testId": "...", "result": {...} }` or `{ "ok": false, "error": "..." }` (status 200 in both cases).
- `POST /api/connections` body: `{ "testId": "...", "label": "Conta" }`. The test must be under 15 minutes old. Saves the key, makes it active, returns state plus `savedId`.
- `POST /api/keys` body: `{ "platform", "key", "secret", "label", "env", "activate" }`. Used for assistant keys.
- `POST /api/keys/:id` edits `label`, `env`, `key`, `secret`, or `clearSecret: true`.
- `POST /api/keys/:id/activate`: for an AI key this also chooses the assistant's model.

Why test before save: a broken key would otherwise fail later on every page load; the server only stores credentials that worked.

## Goals and resources

- `POST /api/goals` body: `name` required; `id`, `kind` (`casa`, `emergencia`, `ppr`, `outro`), `target`, `saved`, `monthly`, `deadline` (`YYYY-MM`), `note`, `primary`, `alloc` (`{ "t212": 300, "a:<assetId>": 500 }`). `400` if `alloc` puts more in a source than it holds.
- `POST /api/goals/alloc` body: `{ "alloc": { "<goalId>": { "t212": 200 } } }`. Same check.
- `POST /api/resources` body: `title` required; `url` must be `http(s)`; `category`, `note`.

## Assistant

`POST /api/assistant/chat` body: `{ "messages": [{ "role": "user", "content": "Quanto rendem os meus dividendos?" }] }`. At most 40 messages, starting and ending with the user. `400` if no assistant key exists.

The response is NDJSON (`application/x-ndjson`), one object per line, with `t` set to `text`, `tool`, `note`, `error` or `done`.
