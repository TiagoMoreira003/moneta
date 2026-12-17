<h1 align="center">moneta</h1>

<p align="center">
  <b>Your whole net worth in one place. Running on your computer, not in someone's cloud.</b><br>
  Stocks, ETFs, savings, PPR, debts, taxes and goals, in a calm dark interface.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#docker">Docker</a> ·
  <a href="#features">Features</a> ·
  <a href="#connections">Connections</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#português">Português</a>
</p>

<p align="center">
  <img src="docs/images/overview.png" alt="Moneta overview dashboard" width="900">
</p>

---

## Why

Most net-worth apps want your bank login and keep your data on their servers. Moneta is the opposite: a small Node server that runs on `localhost`, stores your data in plain files on your machine, and reads your brokers with **read-only** keys. [Privacy](#privacy) lists every service it contacts.

It was built for an investor in Portugal (the interface is in European Portuguese, taxes follow Portuguese rules), but the core works for anyone.

## Features

| | |
|---|---|
| **Visão geral** | Net worth, distribution by category, evolution over time, interest and upcoming dividends. |
| **Investimentos** | A ledger of every position across Trading 212 and IBKR: weight, value, open profit, sector and type breakdown. |
| **Real return** | Your annual return (IRR) for the whole account or only the invested money, next to the same money put into an index (VWCE or S&P 500) on the same days. Trading 212 only. |
| **Dividends** | A calendar of what you received in the last 12 months and an estimate for the next 12, month by month, with gross and withheld amounts. Trading 212 and IBKR. |
| **Impostos** | An estimate of the tax to set aside for sales, dividends and interest, from your real Trading 212 and IBKR history. |
| **Objetivos** | Savings goals with a projection: when you'll get there at your pace, and how much per month you'd need. |
| **Assistente** | Ask questions about your money, using Claude or Google Gemini with your own key. |
| **Recursos** | Short articles in plain language, such as how tax-loss harvesting works. |

<p align="center">
  <img src="docs/images/investments.png" alt="Investments ledger" width="440">
  <img src="docs/images/goals.png" alt="Goals page" width="440">
</p>

<p align="center">
  <img src="docs/images/dividends.png" alt="Dividend calendar: received and estimated dividends per month" width="900">
</p>

## Quick start

You need **[Node.js 20 or newer](https://nodejs.org)**.

```bash
git clone https://github.com/TiagoMoreira003/moneta.git
cd moneta
npm ci
npm start
```

Open **http://localhost:3210**.

On Windows, after `npm ci`, you can also start it by double-clicking **`iniciar.bat`**: it starts the server and opens the browser.

### Updating

Stop Moneta (Ctrl+C in its window), then run this in the `moneta` folder and start it again:

```bash
git pull
npm ci
```

Your data is in another folder, so updating does not touch it. If you downloaded the ZIP instead of using `git clone`, download the new one and run `npm ci` in it. With Docker, see [Docker](#docker).

If `git pull` complains about `package-lock.json`, which can happen with versions before 0.3.2, run `git checkout -- package-lock.json` and try again.

### Options

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3210` | Port of the local server. |
| `MONETA_DATA` | see below | Folder where your data is stored. |
| `MONETA_HOST` | `127.0.0.1` | Address the server listens on. Leave it alone outside a container. |
| `MONETA_LOCAL_URL`, `MONETA_LOCAL_MODEL` | none | Set both to preconfigure a [local assistant](#local-assistant). |

Default data folder:

- **Windows:** `%APPDATA%\Moneta`
- **macOS:** `~/Library/Application Support/Moneta`
- **Linux:** `~/.local/share/moneta`

The data lives outside the code folder on purpose, so updating or deleting the app never touches it, and it never ends up in git.

## Docker

With [Docker](https://docs.docker.com/get-started/get-docker/) you don't need Node.js or an assistant key. Compose starts Moneta and [Ollama](https://ollama.com), and downloads the Qwen 2.5 7B model:

```bash
git clone https://github.com/TiagoMoreira003/moneta.git
cd moneta
docker compose up -d
```

Open **http://localhost:3210**. The first start downloads about 3.5 GB for the Ollama image, then 4.7 GB for the model. Moneta opens as soon as the images are ready; until the model arrives, the assistant tells you to wait. Follow the download with `docker compose logs -f model`. Later starts reuse what is already there.

Each `docker compose up` also loads the model into memory, so the first question does not have to wait for it. `docker compose logs model` says when it is ready. After 30 minutes without questions Ollama frees that memory, and the next question waits while the model loads again.

Keep about 20 GB of disk free. The 7B model needs about 5.5 GB of memory, on the GPU or in Docker. Without a GPU, we suggest a computer with 16 GB and at least 8 GB for Docker. On a laptop with 8 GB of memory we measured:

| | Loading the model | First question, model loaded | Next question |
|---|---|---|---|
| RTX 3060 Laptop (6 GB) | 3 to 4 minutes | about 2 minutes | 4 seconds |
| No GPU | 7 minutes | cut off at the 10-minute limit | not usable |

If your computer is like this one, use [the Ollama you already have](#local-assistant) or a [smaller model](#local-assistant).

**NVIDIA GPU:** on Linux, install the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) first; Docker Desktop on Windows (WSL 2) only needs the driver.

```bash
docker compose -f compose.yaml -f compose.gpu.yaml up -d
```

**Settings** go in a `.env` file next to `compose.yaml`. Run `docker compose up -d` again after changing it.

| Variable | Default | What it does |
|---|---|---|
| `MONETA_PORT` | `3210` | Port on your computer. Only `127.0.0.1` is published. |
| `MONETA_MODEL` | `qwen2.5:7b` | Ollama model to download and use. |
| `MONETA_LOCAL_URL` | `http://ollama:11434/v1` | Address of the model server. |
| `OLLAMA_CONTEXT_LENGTH` | `8192` | Context size. Lower it if memory runs out. |
| `OLLAMA_KEEP_ALIVE` | `30m` | How long the model stays in memory after a question. `-1` keeps it there. |
| `OLLAMA_LOAD_TIMEOUT` | `15m` | How long a stalled model load may take before Ollama gives up. |
| `TZ` | `Europe/Lisbon` | Time zone for dates. |

**Your data** is in the `moneta_data` volume, separate from any data of an `npm start` install. The models are in `moneta_models`.

> **API keys are stored in plain text in that volume.** A container has no system vault, so broker and assistant keys go into `patrimonio.json`. Only the app's user inside the container can read the file (mode `0600`), but anyone who can use Docker on your computer can read it too. A backup contains the keys: keep it private.

| Task | Command |
|---|---|
| Back up | `docker compose cp moneta:/data/patrimonio.json ../patrimonio.json` (saves it next to the `moneta` folder, outside the repository) |
| Update | `git pull`, then `docker compose up -d --build` |
| Stop | `docker compose down` (keeps your data and the model) |

To restore that backup:

```bash
docker compose stop moneta
docker compose run --rm --no-deps -v "${PWD}/..:/backup:ro" moneta cp /backup/patrimonio.json /data/
docker compose up -d
```

**`docker compose down -v` deletes the volumes: all your Moneta data, your keys and the model.** There is no undo without a backup.

## Local assistant

A local model answers on your own computer: no key, no cost, and your questions and finances are not sent to an AI provider.

- **With Docker:** it is already connected. If you add a Claude or Gemini key, choose which one answers in **Definições → Ligações**. If you delete the local connection, Moneta does not add it back.
- **Without Docker:** install [Ollama](https://ollama.com) and run `ollama pull qwen2.5:7b`, or use LM Studio. Then add it in **Definições → Ligações → Modelo local**.

**Change the model (Docker):** set `MONETA_MODEL` in `.env`, for example `MONETA_MODEL=qwen2.5:3b` for a computer with less memory, and run `docker compose up -d`. Choose a model that supports tools. The old one stays on disk until you run `docker compose exec ollama ollama rm qwen2.5:7b`.

**Use the Ollama you already have (Docker):** put this in `.env` and start only Moneta, which skips both downloads. The model must already be in your Ollama.

```bash
MONETA_LOCAL_URL=http://host.docker.internal:11434/v1
```

```bash
docker compose up -d moneta
```

This works as is with Docker Desktop. On Linux, Ollama must also listen on the Docker network address, not only on `127.0.0.1`.

Moneta only accepts model servers on your computer or home network. The one exception is the exact address in `MONETA_LOCAL_URL`, which cannot be set from the interface. Point it only at a server you trust: it receives a summary of your finances with each question.

## Connections

Open **Definições → Ligações** and follow the three steps: choose, paste the key, test and save. Moneta only saves a key after a successful test.

| Service | What you need | Status |
|---|---|---|
| **Trading 212** | An API key with read-only permissions (Account data, Portfolio, Metadata, History). No trading permissions. | Positions, cash, history |
| **Interactive Brokers** | A Flex Web Service token and query ID. [How to create it](https://www.interactivebrokers.com/docs/web-api/flex-web-service/introduction) | Positions, cash, sales, dividends, interest (daily statement) |
| **Binance** | A read-only API key and its secret. See [Crypto exchanges](#crypto-exchanges) | Balances and value in euros |
| **Kraken** | An API key with only the "Query Funds" permission, and its private key. See [Crypto exchanges](#crypto-exchanges) | Balances and value in euros |
| **Anthropic (Claude)** | An API key from console.anthropic.com | Assistant |
| **Google Gemini** | A free API key from aistudio.google.com. On the free tier Google may use the data to improve its products. | Assistant |

Everything else (savings, PPR, emergency fund, debts) you add by hand.

### Interactive Brokers report

In the Client Portal, create an **Activity Flex Query** with:

- **Sections:** Open Positions, Cash Report, Trades (executions) and Cash Transactions (detail). Select all the fields in each one.
- **Format:** XML. **Period:** Last 365 Calendar Days. **Breakout by day:** No.

Then enable the Flex Web Service and copy the token and the query ID. Without Trades and Cash Transactions, positions still work, but the tax estimate and the dividends are incomplete, and Moneta tells you so. If you already had a report connected, add the two sections to it.

IBKR sends one statement per day, with at most 365 days of history. Moneta keeps what it has already read, so the history grows over time. The tax page warns you when a year is only partly covered.

### Crypto exchanges

- **Binance:** in [API Management](https://www.binance.com/en/my/settings/api-management), create a key with only **Enable Reading** on. Moneta refuses keys that can trade, withdraw or transfer.
- **Kraken:** [create a key](https://support.kraken.com/hc/en-us/articles/360000919966-How-to-create-an-API-key) with only **Query Funds** ticked. Moneta can't check the permissions of a Kraken key, so leave everything else off.

Moneta reads balances, including coins in Earn, and shows their value in euros. Coins without a known price are listed but left out of the total. Profit and tax on crypto sales are not calculated. If an exchange can't be reached, Moneta keeps showing the last reading and says how old it is.

If you already added the same crypto by hand, delete that entry, or it counts twice.

Binance has no EU (MiCA) licence and has announced account closures in some EU countries. Check the notices in your account before relying on it.

## Privacy

- The server listens only on `127.0.0.1` and rejects requests from other hosts. With Docker, the port is published only on `127.0.0.1`.
- Your data is in `patrimonio.json`, in the data folder, next to the history and caches read from your brokers and exchanges.
- Moneta keeps daily copies of that file in `backups/` (the last 7, without API keys). If the file is damaged, Moneta sets it aside, restores the latest copy and tells you. The copies are on the same disk, so keep your own backup of the folder somewhere else too.
- API keys go to the system vault (Windows DPAPI, macOS Keychain, or libsecret on Linux). **Without a vault, which is always the case in Docker, they are stored in plain text in `patrimonio.json`.** Definições → Ligações shows which one is in use. Keep the folder private and don't sync it to a shared cloud drive.
- Network requests leave your machine only to:
  - the brokers and crypto exchanges you connect;
  - the assistant provider you choose. Each question goes with a summary of your finances;
  - frankfurter.app, for exchange rates;
  - Yahoo Finance, for the index prices in the return comparison. It receives only the symbol of the index ETF;
  - Google Fonts and cdnjs (Cloudflare), for the font and the chart library.

## Project structure

```
moneta/
├── server.js          # local HTTP server, API, broker connectors, assistant
├── public/index.html  # the whole interface (vanilla HTML, CSS and JS)
├── iniciar.bat        # Windows launcher
├── rule.md            # color system (black to green)
└── DESIGN.md          # design direction and decisions
```

No framework, no build step. Edit a file and restart the server.

## Disclaimer

Moneta is a personal tool, not financial or tax advice. Tax figures are estimates; confirm them with the Autoridade Tributária or an accountant before filing.

## License

[GNU AGPL v3](LICENSE). You can use, study, change and share Moneta freely. If you distribute a modified version, or run one as a service for other people, you must publish your source code under the same license.

---

## Português

**Moneta** junta o teu património num só sítio: ações, ETFs, cripto, poupanças, PPR, dívidas, impostos e objetivos. Corre no teu computador e os dados ficam num ficheiro teu.

**Para correr:** instala o [Node.js 20+](https://nodejs.org), depois

```bash
npm ci
npm start
```

e abre **http://localhost:3210** (no Windows, depois do `npm ci`, basta abrir o `iniciar.bat`).

**Para atualizar:** fecha a Moneta, corre `git pull` e `npm ci` na pasta `moneta` e volta a abri-la. Os teus dados ficam noutra pasta e não são alterados.

**Com Docker:** `docker compose up -d` arranca a Moneta e um assistente local, sem chaves nem configuração. Da primeira vez descarrega cerca de 8 GB. Atenção: `docker compose down -v` apaga os teus dados. Detalhes em [Docker](#docker).

**Ligações:** em Definições → Ligações, cria uma chave da Trading 212 só de leitura, cola, testa e guarda. A Interactive Brokers liga-se com um relatório Flex: vê [que secções incluir](#interactive-brokers-report). A Binance e a Kraken ligam-se com uma chave só de leitura e mostram os saldos em euros, sem lucro nem IRS das vendas de cripto: vê [como criar a chave](#crypto-exchanges). Para o assistente podes usar uma chave da Anthropic ou uma chave gratuita do Google Gemini.

**Os teus dados** ficam em `%APPDATA%\Moneta` (Windows). As chaves ficam no cofre do sistema; sem cofre, como no Docker, ficam em texto simples no ficheiro de dados. Não sincronizes essa pasta com a nuvem. A Moneta guarda cópias diárias em `backups` (as últimas 7, sem chaves) e recupera a mais recente se o ficheiro se danificar.

Os valores de impostos são estimativas informativas, não aconselhamento fiscal.
