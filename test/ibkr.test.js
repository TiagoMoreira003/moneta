const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ibkr = require('../lib/ibkr');
const tax = require('../lib/tax');
const calc = require('../lib/calc');

const RATES = { EUR: 1, USD: 1.25, GBP: 0.8 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} em vez de ${b}`);
const el = (tag, a) => `<${tag} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')} />`;
const AAA = { symbol: 'AAA', conid: '1001', isin: 'US0000000AA1' };
const trade = (a) => el('Trade', { assetCategory: 'STK', ...AAA, description: 'ALFA &amp; CO', currency: 'USD', fxRateToBase: '0.9', tradeDate: '20260310',
  reportDate: '20260310', buySell: 'SELL', quantity: '-10', tradePrice: '50', ibCommission: '-1', fifoPnlRealized: '0', levelOfDetail: 'EXECUTION', ...a });
const cash = (a) => el('CashTransaction', { ...AAA, currency: 'USD', fxRateToBase: '0.9', dateTime: '20260415;202000', settleDate: '20260415', reportDate: '20260415',
  type: 'Dividends', description: 'AAA(US0000000AA1) CASH DIVIDEND USD 0.25 PER SHARE (Ordinary Dividend)', levelOfDetail: 'DETAIL', ...a });
const wht = (a) => cash({ type: 'Withholding Tax', description: 'AAA(US0000000AA1) CASH DIVIDEND USD 0.25 PER SHARE - US TAX', ...a });
const section = (name, rows) => (rows == null ? '' : rows.length ? `<${name}>\n${rows.join('\n')}\n</${name}>` : `<${name} />`);
const report = ({ from = '20260101', to = '20261204', account = 'U0000001', base = 'EUR', trades, cash: c, extra = '' } = {}) =>
  `<FlexQueryResponse queryName="x" type="AF"><FlexStatements count="1"><FlexStatement accountId="${account}" fromDate="${from}" toDate="${to}" period="Custom">
  <AccountInformation accountId="${account}" currency="${base}" ${extra}/>${section('Trades', trades)}${section('CashTransactions', c)}</FlexStatement></FlexStatements></FlexQueryResponse>`;
const add = (h, r, key = 'k') => ibkr.mergeReport(h, report(r), key);
const items = (r) => ibkr.items(add(ibkr.emptyHistory(), r), 'k', RATES);
const none = { sales: [], dividends: [], interest: [] };

test('vendas em dólares ao câmbio do dia, ganhos e perdas, sem câmbios nem lotes', () => {
  const r = items({ trades: [
    trade({ fifoPnlRealized: '100', transactionID: '1' }),
    trade({ fifoPnlRealized: '-40', transactionID: '2', tradeDate: '2026-05-04', dateTime: '2026-05-04, 10:30:00' }),
    trade({ fifoPnlRealized: '100', levelOfDetail: 'CLOSED_LOT' }),
    trade({ fifoPnlRealized: '60', levelOfDetail: 'SYMBOL_SUMMARY' }),
    trade({ fifoPnlRealized: '100', levelOfDetail: 'ORDER' }),
    el('Lot', { ...AAA, fifoPnlRealized: '100', levelOfDetail: 'CLOSED_LOT' }),
    trade({ assetCategory: 'CASH', symbol: 'EUR.USD', fifoPnlRealized: '999' }),
    trade({ buySell: 'BUY', quantity: '10', fifoPnlRealized: '0' }),
    trade({ buySell: 'SELL', fifoPnlRealized: '0', openCloseIndicator: 'O' }),
    trade({ buySell: 'BUY', quantity: '5', fifoPnlRealized: '10', openCloseIndicator: 'C' }),
  ] });
  assert.equal(r.sales.length, 3);
  assert.equal(r.sales[0].name, 'ALFA & CO');
  assert.equal(r.sales[0].ticker, 'ibkr:1001');
  assert.equal(r.sales[1].date, '2026-05-04');
  const e = tax.estimate(2026, [r]);
  near(e.sales.gains, 99); near(e.sales.losses, -36); near(e.sales.net, 63); near(e.sales.tax, 63 * 0.28); near(e.sales.fees, 2.7);
});

test('só com linhas ORDER usa-as; só com subtotais a secção conta como em falta', () => {
  assert.equal(items({ trades: [trade({ levelOfDetail: 'ORDER', fifoPnlRealized: '5' })] }).sales.length, 1);
  assert.equal(items({ trades: [el('Order', { ...AAA, currency: 'EUR', fxRateToBase: '1', tradeDate: '20260101', buySell: 'SELL', fifoPnlRealized: '5', levelOfDetail: 'ORDER' })] }).sales.length, 1);
  assert.deepEqual(ibkr.missingSections(report({ trades: [trade({ levelOfDetail: 'SYMBOL_SUMMARY' })], cash: [] })), ['trades']);
  assert.deepEqual(ibkr.missingSections(report({ trades: [el('Trade', { symbol: 'AAA', tradeDate: '20260101' })], cash: [] })), ['trades']);
});

test('conta em dólares e câmbio em falta', () => {
  const usd = items({ base: 'USD', trades: [trade({ fxRateToBase: '1', fifoPnlRealized: '125' })] });
  near(usd.sales[0].pnlEUR, 100);
  near(items({ trades: [trade({ fxRateToBase: '', fifoPnlRealized: '1,250.00' })] }).sales[0].pnlEUR, 1000);
  const unknown = items({ trades: [trade({ fxRateToBase: '', currency: 'XYZ', fifoPnlRealized: '5' })] });
  assert.deepEqual([...unknown.noRate], ['XYZ']);
  assert.throws(() => items({ trades: [trade({ fifoPnlRealized: 'abc' })] }), /valor inesperado/);
});

test('dividendo com retenção, anulado e lançado de novo, conta uma vez', () => {
  for (const id of [{ actionID: '77' }, {}]) {
    const r = items({ cash: [
      cash({ ...id, amount: '100' }), wht({ ...id, amount: '-30' }),
      cash({ ...id, amount: '-100', reportDate: '20260601', fxRateToBase: '0.8' }), wht({ ...id, amount: '30', reportDate: '20260601', fxRateToBase: '0.8' }),
      cash({ ...id, amount: '100', reportDate: '20260601', fxRateToBase: '0.8' }), wht({ ...id, amount: '-15', reportDate: '20260601', fxRateToBase: '0.8' }),
      cash({ levelOfDetail: 'SUMMARY', amount: '100' }),
    ] });
    assert.equal(r.dividends.length, 1);
    assert.equal(r.dividends[0].qty, 400);
    near(r.dividends[0].grossEUR, 90);
    near(r.dividends[0].withheld, 27 - 24 + 12);
    near(tax.estimate(2026, [r]).dividends.tax, 90 * 0.28 - 13.5);
  }
});

test('um dividendo anulado por completo desaparece, mesmo com outro câmbio e outra data', () => {
  const later = { dateTime: '20260501', settleDate: '20260501', reportDate: '20260501', fxRateToBase: '0.8' };
  const r = items({ cash: [cash({ amount: '100' }), wht({ amount: '-15' }), cash({ amount: '-100', ...later }), wht({ amount: '15', ...later })] });
  assert.deepEqual(r.dividends, []);
});

test('a correção de uma retenção sem o dividendo no histórico continua a contar', () => {
  const r = items({ cash: [wht({ amount: '5', actionID: '9' })] });
  assert.equal(r.dividends[0].correction, true);
  const e = tax.estimate(2026, [r]).dividends;
  assert.equal(e.count, 0);
  near(e.withheld, -4.5); near(e.tax, 4.5);
});

test('títulos portugueses e pagamentos em substituição', () => {
  const pt = { symbol: 'PPP', conid: '5', isin: 'PT0000000AA1', currency: 'EUR', fxRateToBase: '1' };
  const r = items({ cash: [cash({ ...pt, amount: '100' }), wht({ ...pt, amount: '-28' }),
    cash({ type: 'Payment In Lieu Of Dividends', description: 'AAA(US0000000AA1) PAYMENT IN LIEU OF DIVIDEND', amount: '10' })] });
  const e = tax.estimate(2026, [r]).dividends;
  assert.equal(e.count, 2); near(e.ptGross, 100); near(e.tax, 9 * 0.28);
  assert.equal(r.dividends[1].qty, null);
});

test('juros com retenção irlandesa; os juros pagos não descontam', () => {
  const noSec = { symbol: '', conid: '', isin: '', currency: 'EUR', fxRateToBase: '1' };
  const r = items({ cash: [
    cash({ ...noSec, type: 'Broker Interest Received', description: 'EUR CREDIT INT FOR JAN-2026', amount: '50' }),
    wht({ ...noSec, description: 'WITHHOLDING @ 20% ON CREDIT INT FOR JAN-2026', amount: '-10' }),
    cash({ ...noSec, type: 'Broker Interest Paid', description: 'USD DEBIT INT', amount: '-7' }),
    cash({ ...noSec, type: 'Deposits/Withdrawals', description: 'CASH RECEIPTS', amount: '1000' }),
  ] });
  assert.deepEqual(r.dividends, []);
  assert.deepEqual(tax.estimate(2026, [r]).interest, { received: 50, tax: 14.000000000000002, withheld: 10 });
});

test('secção em falta não é o mesmo que secção vazia', () => {
  assert.deepEqual(ibkr.missingSections(report({ trades: [] })), ['cash']);
  assert.deepEqual(ibkr.missingSections(report({})), ['trades', 'cash']);
  assert.deepEqual(ibkr.missingSections(report({ trades: [], cash: [] }).replace('<Trades />', '<Trades></Trades>')), []);
  const c = ibkr.coverage(add(ibkr.emptyHistory(), { trades: [], from: '20260201' }), 'k', '2026-01-01');
  assert.deepEqual(c, { missing: ['cash'], from: '2026-02-01', to: '2026-12-04', partial: true });
  assert.equal(ibkr.coverage(add(ibkr.emptyHistory(), { trades: [], cash: [], from: '20260201', extra: 'dateOpened="20260201"' }), 'k', '2026-01-01').partial, false);
});

test('extratos sobrepostos substituem o período comum e mantêm o que é mais antigo', () => {
  const t = (id, d, pnl) => trade({ transactionID: id, tradeDate: d, reportDate: d, fifoPnlRealized: pnl });
  let h = add(ibkr.emptyHistory(), { from: '20250101', to: '20251231', trades: [t('1', '20250201', '1'), t('2', '20250901', '2')], cash: [] });
  h = add(h, { from: '20250601', to: '20260531', trades: [t('2b', '20250901', '3'), t('3', '20260301', '4')], cash: [] });
  h = add(h, { from: '20250601', to: '20260531', trades: [t('2b', '20250901', '3'), t('3', '20260301', '4')], cash: [] });
  assert.deepEqual(h.accounts.U0000001.trades.rows.map((r) => r.pnl), [1, 3, 4]);
  assert.deepEqual(ibkr.coverage(h, 'k', '2025-01-01'), { missing: [], from: '2025-01-01', to: '2026-05-31', partial: false });
  // Uma falha no meio recomeça o período; preenchê-la volta a juntar tudo
  const gap = add(h, { from: '20260801', to: '20261201', trades: [], cash: [] });
  assert.equal(ibkr.coverage(gap, 'k', '2026-01-01').from, '2026-08-01');
  assert.equal(ibkr.coverage(gap, 'k', '2026-01-01').partial, true);
  assert.equal(gap.accounts.U0000001.trades.rows.length, 3);
  assert.equal(ibkr.coverage(add(gap, { from: '20260601', to: '20260731', trades: [], cash: [] }), 'k', '2026-01-01').from, '2025-01-01');
  // Um fim de semana sem extrato não é uma falha (4/12/2026 é sexta)
  const fri = add(ibkr.emptyHistory(), { from: '20261201', to: '20261204', trades: [], cash: [] });
  assert.equal(ibkr.coverage(add(fri, { from: '20261207', to: '20261207', trades: [], cash: [] }), 'k', '2026-01-01').from, '2026-12-01');
});

test('uma correção com data fora do período não se repete', () => {
  const row = { cash: [cash({ amount: '10', reportDate: '', dateTime: '20250301', settleDate: '20250301' })] };
  assert.equal(add(add(ibkr.emptyHistory(), row), row).accounts.U0000001.cash.rows.length, 1);
});

test('cada chave só usa as linhas da sua conta', () => {
  let h = add(ibkr.emptyHistory(), { trades: [trade({ fifoPnlRealized: '1' })], cash: [] }, 'a');
  h = add(h, { account: 'U0000002', trades: [trade({ fifoPnlRealized: '2' })], cash: [] }, 'b');
  assert.deepEqual(ibkr.items(h, 'b', RATES).sales.map((s) => s.pnlEUR), [1.8]);
  assert.deepEqual(ibkr.items(h, 'c', RATES).sales, []);
});

test('ficheiro do histórico danificado é posto de lado; ilegível nunca é substituído', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moneta-ibkr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'ibkr-historico.json'), o = { log: { warn() {} }, readRetry: { tries: 1 } };
  fs.writeFileSync(file, '{"v":1,"acc');
  ibkr.openHistory(file, o).add(report({ trades: [], cash: [] }), 'k');
  const aside = fs.readdirSync(dir).find((f) => f.includes('danificado'));
  assert.equal(fs.readFileSync(path.join(dir, aside), 'utf8'), '{"v":1,"acc');
  const again = ibkr.openHistory(file, o);
  assert.deepEqual(again.get().keys.k, ['U0000001']);
  again.forget('k');
  assert.deepEqual(Object.keys(ibkr.openHistory(file, o).get().accounts), ['U0000001']);
  assert.equal(ibkr.openHistory(file, o).get().keys.k, undefined);
  fs.unlinkSync(file); fs.mkdirSync(file);
  assert.throws(() => ibkr.openHistory(file, o).add(report({ trades: [], cash: [] }), 'k'));
});

test('as ações do dividendo servem a estimativa do calendário', () => {
  const [d] = items({ cash: [cash({ amount: '100' }), wht({ amount: '-15' })] }).dividends;
  const e = calc.estimateDividends([{ date: d.date, ticker: d.ticker, net: d.netEUR, gross: d.grossEUR, withheld: d.withheld, qty: d.qty }], [{ ticker: 'ibkr:1001', quantity: 800 }], '2026-12-06');
  assert.deepEqual(e, [{ ym: '2027-04', ticker: 'ibkr:1001', net: 153, gross: 180, withheld: 27 }]);
});

const T212 = {
  orders: [
    { side: 'SELL', date: '2026-02-01T10:00:00Z', ticker: 'BBB_US_EQ', name: 'Beta', qty: 1, pnl: 200, pnlCcy: 'EUR', fees: 0.5 },
    { side: 'SELL', date: '2025-02-01T10:00:00Z', ticker: 'BBB_US_EQ', name: 'Beta', qty: 1, pnl: 999, pnlCcy: 'EUR', fees: 0 },
    { side: 'BUY', date: '2026-02-01T10:00:00Z', ticker: 'BBB_US_EQ', name: 'Beta', qty: 1, pnl: null },
  ],
  dividends: [
    { date: '2026-03-01T10:00:00Z', ticker: 'BBB_US_EQ', amountEUR: 17, qty: 10, grossPerShare: 2.5, tickerCcy: 'USD' },
    { date: '2026-03-02T10:00:00Z', ticker: 'PPP_PT_EQ', amountEUR: 72, qty: 10, grossPerShare: 10, tickerCcy: 'EUR' },
  ],
  transactions: [{ type: 'INTEREST_ON_FREE_CASH', date: '2026-01-31T10:00:00Z', amount: 10, ccy: 'EUR' }, { type: 'DEPOSIT', date: '2026-01-31T10:00:00Z', amount: 500, ccy: 'EUR' }],
};

test('só Trading 212: os mesmos números de sempre', () => {
  const e = tax.estimate(2026, [tax.t212Items(T212, { BBB_US_EQ: { short: 'BBB' } }, RATES)]);
  assert.equal(e.sales.net, 200); near(e.sales.tax, 56); assert.equal(e.sales.fees, 0.5);
  assert.deepEqual(e.sales.list, [{ broker: 't212', date: '2026-02-01T10:00:00Z', ticker: 'BBB_US_EQ', short: 'BBB', name: 'Beta', qty: 1, pnl: 200 }]);
  near(e.dividends.gross, 120); near(e.dividends.withheld, 31); near(e.dividends.credit, 31); near(e.dividends.tax, 2.6); assert.equal(e.dividends.ptGross, 100);
  near(e.interest.received, 10); assert.equal(e.interest.withheld, 0);
});

test('as duas corretoras: as perdas da IBKR abatem os ganhos da Trading 212', () => {
  const ib = items({ trades: [trade({ fifoPnlRealized: '-100' })], cash: [cash({ amount: '100' }), wht({ amount: '-15' })] });
  const e = tax.estimate(2026, [tax.t212Items(T212, {}, RATES), ib]);
  assert.equal(e.sales.count, 2); near(e.sales.net, 110); near(e.sales.tax, 30.8);
  assert.deepEqual(e.sales.list.map((s) => [s.broker, s.short]), [['ibkr', 'AAA'], ['t212', 'BBB']]);
  near(e.dividends.gross, 210); near(e.dividends.tax, 2.6 + 11.7);
  assert.equal(tax.estimate(2026, [{ ...none, sales: ib.sales }]).sales.tax, 0);
});
