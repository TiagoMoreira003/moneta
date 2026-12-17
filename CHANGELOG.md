# Changelog

All notable changes to Moneta. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [Semantic Versioning](https://semver.org/), and entries are grouped by [Conventional Commits](https://www.conventionalcommits.org/) type.

## [Unreleased]

## [0.4.2] - 2026-12-17

**To update:** run `git pull` and `npm ci`, then restart Moneta.

### Bug Fixes

- **investments:** the account bar always stays on one row. On a computer, accounts that do not fit move to a "Mais" button that opens a list; on a phone the bar slides and fades where there is more. ([#27])
- **overview:** the overview shows every connected account. The "Trading 212" card is now "Corretoras", with the value, freshness and open profit of each account, and "Património líquido" lists every place your money is, adding up to your assets. ([#27])

## [0.4.1] - 2026-12-17

**To update:** run `git pull` and `npm ci`, then restart Moneta.

### Features

- **site:** a short opening on the website: the title is written, then the net worth screenshot rises into place. It is skipped with reduced motion. ([#24])

### Bug Fixes

- **investments:** Binance and Kraken use the same page as every other broker, with their own tabs, and count in the totals, weights, positions and sectors. The separate crypto card is gone. ([#25])
- **investments:** quantities are hidden in privacy mode for every broker. ([#25])

## [0.4.0] - 2026-12-17

**To update:** run `git pull` and `npm ci`, then restart Moneta.

### Features

- **crypto:** connect Binance and Kraken with read-only keys. Moneta shows your coins, including Earn, with their value in euros, and adds them to your net worth. ([#22])
- **crypto:** Binance keys that can trade, withdraw or transfer are refused. ([#22])
- **assistant:** knows your exchange balances, and says that crypto sales are not in the tax estimate. ([#22])

### Documentation

- **readme:** how to connect Binance and Kraken, and what is not covered. ([#22])
- **site:** Binance and Kraken are no longer marked as coming soon. ([#22])

## [0.3.2] - 2026-12-10

**To update:** run `git pull` and `npm ci`, then restart Moneta. If `git pull` complains about `package-lock.json`, run `git checkout -- package-lock.json` first.

### Bug Fixes

- **assistant:** suggested questions and tips no longer assume someone else's goals, and follow your own data. ([#20])
- **assistant:** the tax tip shows the same amount as the tax page. ([#20])
- **assistant:** portfolio, dividend and tax tips include Interactive Brokers. ([#20])
- **investments:** diversified ETFs no longer count as a concentrated sector, in the tips and in Investimentos. ([#20])
- **install:** `package-lock.json` matches the project, so installing no longer changes it and later updates with `git pull` are not blocked. ([#20])

### Documentation

- **readme:** how to update, and `npm ci` to install. ([#20])

## [0.3.1] - 2026-12-06

### Bug Fixes

- **connections:** broker errors always say which broker failed, and the IBKR error in taxes and dividends links to the connection settings, where an expired token can be replaced. ([#18])
- **connections:** the Flex report sections have the same names in the setup steps and in the warnings, with the English name used by IBKR. ([#18])
- **taxes:** spacing between the list of sales and the note about manual values. ([#18])

## [0.3.0] - 2026-12-06

**If you already use Interactive Brokers:** add the Trades and Cash Transactions sections to your Flex report, so that taxes and dividends are complete. The [README](https://github.com/TiagoMoreira003/moneta#interactive-brokers-report) has the full setup.

### Features

- **taxes:** the tax estimate includes Interactive Brokers sales, dividends and interest, and works with IBKR alone. The page says when something is missing or a year is only partly covered. Gains in foreign currency are approximate: they use the exchange rate of the sale day. ([#16])
- **investments:** the dividend calendar includes Interactive Brokers, together or per broker. ([#16])
- **data:** daily copies of the data file (the last 7), without API keys. ([#16])
- **assistant:** local models through Ollama, LM Studio or another OpenAI-compatible server on your computer or home network. ([#11])
- **security:** API keys are kept in the system vault (Windows DPAPI, macOS Keychain, or libsecret on Linux) and existing keys move there on the first start. Without a vault they stay in the data file, with a warning. ([#11])
- **docker:** `docker compose up` starts Moneta with a local assistant (Ollama and Qwen 2.5 7B) already connected, with no key or setup. An optional `compose.gpu.yaml` uses an NVIDIA GPU. In the container, API keys are stored in plain text in the data volume. ([#15])
- **website:** [landing page](https://tiagomoreira003.github.io/moneta/) on GitHub Pages. ([#13], [#14])

### Bug Fixes

- **data:** a damaged `patrimonio.json` no longer opens as an empty app that then overwrites your data. Moneta keeps the damaged file, restores the latest copy and shows a notice. ([#16])
- **security:** on Windows, a key vault file that cannot be read is never overwritten, so a brief file lock cannot erase saved API keys. ([#16])
- **launcher:** `iniciar.bat` keeps its window open when the server stops with an error, so the message can be read. ([#16])

### Documentation

- **readme:** Interactive Brokers status and report setup, and the full list of services the app contacts. ([#16])

## [0.2.0] - 2026-12-01

### Features

- **investments:** Interactive Brokers support (read-only Flex report) alongside Trading 212. Investimentos shows both brokers together or one at a time, and a position held in both appears as a single row with a "where is it" breakdown. ([#1], [#2])
- **investments:** real return card with the money-weighted annual return (IRR), which accounts for how long each euro was invested. ([#3], [#4])
  - **Whole account:** deposits against today's value, idle cash and interest included.
  - **Invested only:** buys, sells and dividends, idle cash left out.
  - **Index comparison:** in both views, the same money on the same days in the world index (VWCE) or the S&P 500 (SXR8).
- **investments:** dividend calendar with what you received in the last 12 months and an estimate for the next 12, month by month, with gross and withheld amounts per payment. The estimate uses the latest amount per share times the shares you hold today. ([#6])
- **assistant:** local agent loop with read and calculation tools (dividend tax, PPR deduction, projections), instead of answering from a summary only. ([#2])

### Changes

- **overview:** the dividends card now shows received and expected totals and the next 3 payments, with a link to the calendar. ([#6])
- **goals:** the goal chart always gives the history its own share of the width, even when the deadline is years away, and "today" sits on the right day. ([#5])
- **goals:** the History dialog shows how the value changed, where the money comes from, and the changes in plain language. ([#5])
- **trading212:** the cached history now also keeps deposits, withdrawals and buy orders, so it is read again on the first launch after updating (this can take a minute). ([#3], [#4])

### Bug Fixes

- **goals:** false "you assigned 0 € too much" warning when the allocation matched the free cash to the cent. ([#5])
- **taxes:** the interest tax estimate only counts interest, now that the history also stores deposits. ([#3])

## [0.1.0] - 2026-11-27

First release: net worth, Trading 212 investments, tax estimate, PPR, goals, assistant and resources, in a local app.

[Unreleased]: https://github.com/TiagoMoreira003/moneta/compare/v0.4.2...HEAD
[0.4.2]: https://github.com/TiagoMoreira003/moneta/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/TiagoMoreira003/moneta/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/TiagoMoreira003/moneta/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/TiagoMoreira003/moneta/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/TiagoMoreira003/moneta/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/TiagoMoreira003/moneta/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/TiagoMoreira003/moneta/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/TiagoMoreira003/moneta/releases/tag/v0.1.0
[#1]: https://github.com/TiagoMoreira003/moneta/pull/1
[#2]: https://github.com/TiagoMoreira003/moneta/pull/2
[#3]: https://github.com/TiagoMoreira003/moneta/pull/3
[#4]: https://github.com/TiagoMoreira003/moneta/pull/4
[#5]: https://github.com/TiagoMoreira003/moneta/pull/5
[#6]: https://github.com/TiagoMoreira003/moneta/pull/6
[#11]: https://github.com/TiagoMoreira003/moneta/pull/11
[#13]: https://github.com/TiagoMoreira003/moneta/pull/13
[#14]: https://github.com/TiagoMoreira003/moneta/pull/14
[#15]: https://github.com/TiagoMoreira003/moneta/pull/15
[#16]: https://github.com/TiagoMoreira003/moneta/pull/16
[#18]: https://github.com/TiagoMoreira003/moneta/pull/18
[#20]: https://github.com/TiagoMoreira003/moneta/pull/20
[#22]: https://github.com/TiagoMoreira003/moneta/pull/22
[#24]: https://github.com/TiagoMoreira003/moneta/pull/24
[#25]: https://github.com/TiagoMoreira003/moneta/pull/25
[#27]: https://github.com/TiagoMoreira003/moneta/pull/27
