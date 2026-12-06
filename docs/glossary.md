# Glossary

Each term is defined once here and used the same way in every document. UI labels are quoted as they appear in the app.

| English | Portuguese (UI) | Meaning in Moneta |
|---|---|---|
| Net worth | Património líquido | Assets minus liabilities |
| Liability | Dívida / crédito | An asset of type `divida`; subtracted from net worth |
| Free cash | Dinheiro livre | Uninvested cash in a broker. Stored under category `emergencia` in `byCat` |
| Snapshot | Fotografia diária | One entry in `history`: net worth and categories for a day |
| Evolution | Evolução | The chart of snapshots over time |
| Distribution | Distribuição | Net worth split by category |
| Position | Posição | A holding at a broker: ticker, quantity, value |
| Ticker | Ticker | Trading 212 instrument code (e.g. `AAA_US_EQ`); the short ticker is `AAA` |
| Real return | Rentabilidade real | The card comparing money put in with value today, as an IRR |
| IRR | TIR (taxa interna de rentabilidade) | Money-weighted annual return: the rate that makes the value of all cash flows zero |
| TWR | Rentabilidade ponderada pelo tempo | Time-weighted return. Not used (see decisions) |
| Benchmark | Índice de comparação | VWCE (world) or SXR8 (S&P 500): the same money on the same days in that ETF |
| Whole account | Toda a conta | Return view using deposits and withdrawals |
| Invested only | Só o investido | Return view using buys, sells and dividends |
| Dividend calendar | Calendário de dividendos | Received dividends (last 12 months) and estimates (next 12) |
| Gross / net | Bruto / líquido | Dividend before / after withholding |
| Withholding | Retenção na fonte | Tax kept by the source country before payment |
| Tax credit | Crédito de imposto | Foreign withholding deducted from the Portuguese tax, up to 15 % in Moneta |
| IRS | IRS | Portuguese personal income tax |
| Anexo J | Anexo J | IRS annex for income from foreign sources (e.g. a foreign broker) |
| Autonomous rate | Taxa autónoma / liberatória | The flat 28 % rate on gains, dividends and interest |
| Capital gain / loss | Mais-valia / menos-valia | Result of a sale |
| PPR | PPR (Plano Poupança Reforma) | Retirement savings plan with an IRS deduction capped by age |
| Unit price | Valor da UP (unidade de participação) | Price of one unit of a PPR or fund |
| Contribution | Entrega | Money put into a PPR or fund (an asset `movement`) |
| Goal | Objetivo / Meta | A savings target funded by allocating free cash |
| Allocation | Atribuição / repartição | Euros of a cash source assigned to a goal |
| Flex report | Relatório Flex | IBKR's daily statement, read with a token and report ID |
| Scope | Permissão | A Trading 212 key permission, e.g. `history:dividends` |
| Stale | Desatualizado | A cached broker value served after a failed refresh |
