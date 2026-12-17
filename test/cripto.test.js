const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cripto = require('../lib/cripto');

const CRED = { key: 'CHAVEficticia123', secret: 'c2VncmVkb0ZpY3RpY2lv' };
const RATES = { EUR: 1, USD: 1.25 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} em vez de ${b}`);
const reply = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const by = (value, asset) => value.items.find((i) => i.asset === asset);

// fetch a fingir: routes[caminho] é um corpo, uma Response ou uma função que os devolve
function mock(routes) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, url, query: u.searchParams, options });
    if (!(u.pathname in routes)) return reply({ code: -1, msg: 'x' }, 400);
    const v = typeof routes[u.pathname] === 'function' ? await routes[u.pathname](u, options) : routes[u.pathname];
    return v instanceof Response ? v : reply(v);
  };
  return { fetch, calls };
}

const ACCOUNT = '/api/v3/account', FUNDING = '/sapi/v1/asset/get-funding-asset', FLEX = '/sapi/v1/simple-earn/flexible/position',
  LOCKED = '/sapi/v1/simple-earn/locked/position', PRICES = '/api/v3/ticker/price', PERMS = '/sapi/v1/account/apiRestrictions';
const TICKERS = Object.entries({ BTCEUR: 40000, BTCUSDT: 50000, EURUSDT: 1.25, LDOUSDT: 2.5, ALTBTC: 0.001, OUSDT: 99, ZERUSDT: 0, SOLUSDT: 125 })
  .map(([symbol, price]) => ({ symbol, price: String(price) }));
const spot = (o) => ({ balances: Object.entries(o).map(([asset, free]) => ({ asset, free: String(free), locked: '0' })) });
const rows = (...list) => ({ rows: list, total: list.length });
const binance = (o = {}) => ({ [ACCOUNT]: spot({}), [FUNDING]: [], [FLEX]: rows(), [LOCKED]: rows(), [PRICES]: TICKERS, ...o });
const loadB = async (routes) => (await cripto.loadBinance(CRED, { fetch: mock(routes).fetch, rates: RATES })).value;

const BALANCE = '/0/private/BalanceEx';
const ASSETS = Object.fromEntries(Object.entries({ XXBT: 'XBT', ZEUR: 'EUR', ZUSD: 'USD', XXDG: 'XDG', XETH: 'ETH', ETH2: 'ETH2', DOT: 'DOT', SOL: 'SOL', USDT: 'USDT',
  RE: 'RE', REZ: 'REZ', LUNA2: 'LUNA2', LUNA: 'LUNA', A: 'A', AA: 'AA' }).map(([id, altname]) => [id, { altname }]));
const PAIRS = Object.fromEntries(Object.entries({ XXBTZEUR: 40000, XETHZEUR: 2000, XDGUSD: 0.125, DOTEUR: 5, SOLEUR: 100, USDTZUSD: 1, REZUSD: 10, AAEUR: 7 })
  .map(([k, v]) => [k, { c: [String(v), '1'] }]));
const ok = (result) => ({ error: [], result });
const kraken = (balances) => ({ '/0/public/Assets': ok(ASSETS), '/0/public/Ticker': ok(PAIRS),
  [BALANCE]: ok(Object.fromEntries(Object.entries(balances).map(([k, v]) => [k, typeof v === 'object' ? v : { balance: String(v), hold_trade: '0' }]))) });
const loadK = async (balances) => (await cripto.loadKraken(CRED, { fetch: mock(kraken(balances)).fetch, rates: RATES })).value;

test('assinaturas: vetores oficiais da Binance e da Kraken', () => {
  assert.equal(cripto.signBinance('symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559',
    'NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j'), 'c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71');
  assert.equal(cripto.signKraken('/0/private/AddOrder', '1616492376594', 'nonce=1616492376594&ordertype=limit&pair=XBTUSD&price=37500&type=buy&volume=1.25',
    'kQH5HW/8p1uGOVjbgWA7FunAmGO8lsSUXNsu3eow76sz84Q18fWxnyRzBHCd3pd5nE9qa99HAZtuZuj6F1huXg=='),
  '4/dpxb3iT4tp/ZCVEwSnEsLxx0bqyhLpdfOpc6fn7OR8+UClSV5n9E6aSS8MPtnRfp32bAb0nmbRn6H8ndwLUQ==');
});

test('Binance: a assinatura cobre exatamente os parâmetros enviados', async () => {
  const m = mock(binance());
  await cripto.loadBinance(CRED, { fetch: m.fetch, rates: RATES });
  const signed = m.calls.filter((c) => c.query.has('signature'));
  assert.equal(signed.length, 4);
  for (const c of signed) {
    const [, query, signature] = /\?(.*)&signature=(\w+)$/.exec(c.url);
    assert.equal(signature, cripto.signBinance(query, CRED.secret));
    assert.equal(c.options.headers['X-MBX-APIKEY'], CRED.key);
  }
  assert.equal(m.calls.find((c) => c.path === PRICES).query.get('symbolStatus'), 'TRADING');
});

test('Binance: LD com a posição no Earn não conta duas vezes', async () => {
  const v = await loadB(binance({ [ACCOUNT]: spot({ LDUSDT: 100, USDT: 50 }), [FLEX]: rows({ asset: 'USDT', totalAmount: '100' }), [LOCKED]: rows({ asset: 'BTC', amount: '0.1' }) }));
  near(by(v, 'USDT').qty, 150); near(by(v, 'USDT').earnQty, 100); near(by(v, 'USDT').value, 120);
  near(by(v, 'BTC').earnQty, 0.1);
  near(v.totalEUR, 4120);
  assert.deepEqual(v.items.map((i) => i.asset), ['BTC', 'USDT']);
  assert.deepEqual(v.missing, []);
});

test('Binance: LD sem posição no Earn, ou com o Earn em falha, conta como o ativo de base', async () => {
  const some = await loadB(binance({ [ACCOUNT]: spot({ LDBTC: 1, LDUSDT: 10 }), [FLEX]: rows({ asset: 'USDT', totalAmount: '10' }) }));
  near(by(some, 'BTC').earnQty, 1); near(by(some, 'USDT').qty, 10);
  const failed = await loadB(binance({ [ACCOUNT]: spot({ LDBTC: 1, BTC: 1 }), [FLEX]: reply({ code: -1 }, 500) }));
  near(by(failed, 'BTC').qty, 2); near(by(failed, 'BTC').earnQty, 1);
  assert.deepEqual(failed.missing, ['earn']);
});

test('Binance: LDO é a Lido, mesmo havendo um ativo O', async () => {
  const v = await loadB(binance({ [ACCOUNT]: spot({ LDO: 10, LDLDO: 5 }) }));
  assert.deepEqual(v.items.map((i) => [i.asset, i.qty, i.value, i.earnQty]), [['LDO', 15, 30, 5]]);
});

test('Binance: junta spot, funding e Earn; uma leitura opcional em falha fica assinalada', async () => {
  const fund = { asset: 'BTC', free: '0.1', locked: '0.1', freeze: '0.1', withdrawing: '0.1' };
  const account = { balances: [{ asset: 'BTC', free: '0.5', locked: '0.1' }, { asset: 'EUR', free: '20', locked: '0' }, { asset: 'USD', free: '125', locked: '0' }] };
  const v = await loadB(binance({ [ACCOUNT]: account, [FUNDING]: [fund] }));
  near(by(v, 'BTC').qty, 1); near(v.totalEUR, 40120); near(v.freeEUR, 120);
  assert.equal(by(v, 'EUR').kind, 'dinheiro');
  const p = await loadB(binance({ [ACCOUNT]: account, [FUNDING]: reply({ code: -2015 }, 401), [LOCKED]: reply('<html>', 502) }));
  assert.deepEqual(p.missing, ['funding', 'earn']); near(by(p, 'BTC').qty, 0.6);
  await assert.rejects(loadB(binance({ [ACCOUNT]: reply({ code: -1 }, 500) })), /problemas/);
});

test('Binance: o Earn lê todas as páginas', async () => {
  const all = Array.from({ length: 150 }, () => ({ asset: 'BTC', totalAmount: '1' }));
  const v = await loadB(binance({ [FLEX]: (u) => { const i = (u.searchParams.get('current') - 1) * 100; return { rows: all.slice(i, i + 100), total: 150 }; } }));
  near(by(v, 'BTC').qty, 150);
});

test('Binance: preços indiretos e ativos sem preço', async () => {
  const v = await loadB(binance({ [ACCOUNT]: spot({ USDT: 10, ALT: 2, SOL: 1, NADA: 7, ZER: 3 }) }));
  near(by(v, 'USDT').price, 0.8); near(by(v, 'ALT').value, 80); near(by(v, 'SOL').value, 100);
  assert.equal(by(v, 'USDT').kind, 'cripto');
  assert.deepEqual(v.unpriced, [{ asset: 'NADA', qty: 7 }, { asset: 'ZER', qty: 3 }]);
  near(v.totalEUR, 188);
});

test('sem câmbios do BCE, o dinheiro usa os pares da exchange ou fica sem preço', () => {
  const find = (a, b) => ({ EURUSDT: 1.25, USDTTRY: 40, BTCJPY: 5e6 })[a + b] || null;
  const price = cripto.eurPricer(find, { EUR: 1 });
  near(price('USDT'), 0.8);
  assert.equal(price('GBP'), null);
  assert.equal(price('BTC'), null);
});

test('Binance: recusa chaves que fazem mais do que ler', async () => {
  const perms = { enableReading: true, enableWithdrawals: false, enableInternalTransfer: false, enableMargin: false, enableFutures: false, permitsUniversalTransfer: false,
    enableVanillaOptions: false, enableFixApiTrade: false, enableSpotAndMarginTrading: false, enablePortfolioMarginTrading: false };
  cripto.checkBinancePermissions(perms);
  for (const f of Object.keys(perms).slice(1)) assert.throws(() => cripto.checkBinancePermissions({ ...perms, [f]: true }), /desliga "/, f);
  assert.throws(() => cripto.checkBinancePermissions({ ...perms, enableReading: false }), /liga "Enable Reading"/);
  assert.throws(() => cripto.checkBinancePermissions({}), /inesperada/);
  const m = mock(binance({ [PERMS]: { ...perms, enableWithdrawals: true, enableSpotAndMarginTrading: true } }));
  await assert.rejects(cripto.testBinance(CRED, { fetch: m.fetch, rates: RATES }), /"Enable Withdrawals", "Enable Spot & Margin Trading"/);
  assert.deepEqual(m.calls.map((c) => c.path), [PERMS]);
});

test('Binance: acerta o relógio e repete uma só vez', async () => {
  let server = 5_000_000;
  const strict = (u) => (Math.abs(u.searchParams.get('timestamp') - server) > 10_000 ? reply({ code: -1021, msg: 'x' }, 400) : spot({ BTC: 1 }));
  const good = mock(binance({ [ACCOUNT]: strict, '/api/v3/time': () => ({ serverTime: server }) }));
  const { value } = await cripto.loadBinance(CRED, { fetch: good.fetch, rates: RATES, now: () => 1_000_000 });
  near(value.totalEUR, 40000);
  const bad = mock(binance({ [ACCOUNT]: reply({ code: -1021 }, 400), '/api/v3/time': { serverTime: server } }));
  bad.fetch = ((f) => async (u, o) => (u.includes(ACCOUNT) ? (await f(u, o), reply({ code: -1021 }, 400)) : f(u, o)))(bad.fetch);
  await assert.rejects(cripto.loadBinance(CRED, { fetch: bad.fetch, rates: RATES }), /relógio/);
  assert.equal(bad.calls.filter((c) => c.path === ACCOUNT).length, 2);
});

test('Kraken: sufixos, nomes internos e ETH2', async () => {
  const v = await loadK({ XXBT: { balance: '1', hold_trade: '0.4', credit: '5', credit_used: '0' }, 'XBT.F': '0.5', 'XBT.M': '0.5', 'DOT28.S': '10', 'DOT.P': '1', 'SOL03.S': '2', 'ETH2.S': '1', ETH2: '1',
    XXDG: '100', ZEUR: '10', 'EUR.HOLD': '5', 'EUR.M': '5', ZUSD: '12.5', SOL: '0' });
  near(by(v, 'BTC').qty, 2); near(by(v, 'BTC').earnQty, 1);
  near(by(v, 'DOT').qty, 11); near(by(v, 'DOT').earnQty, 11); near(by(v, 'SOL').value, 200);
  near(by(v, 'ETH').qty, 2); near(by(v, 'ETH').earnQty, 1);
  near(by(v, 'DOGE').value, 10);
  near(by(v, 'EUR').qty, 20); near(by(v, 'EUR').earnQty, 5);
  near(v.freeEUR, 30);
  assert.deepEqual(v.unpriced, []);
});

test('Kraken: um ativo tokenizado (.T) ou de sufixo desconhecido nunca usa o preço da moeda', async () => {
  const v = await loadK({ 'SOL.T': '3', 'SOL.T.HOLD': '1', 'ETH.INK': '2', 'LUNA2.S': '1' });
  assert.deepEqual(v.items, []);
  assert.deepEqual(v.unpriced, [{ asset: 'SOL.T', qty: 4 }, { asset: 'ETH.INK', qty: 2 }, { asset: 'LUNA2', qty: 1 }]);
});

test('Kraken: os pares são exatos', async () => {
  const v = await loadK({ RE: '1', REZ: '1', A: '1', AA: '1', USDT: '10' });
  near(by(v, 'REZ').value, 8); near(by(v, 'AA').value, 7); near(by(v, 'USDT').value, 8);
  assert.deepEqual(v.unpriced.map((u) => u.asset), ['RE', 'A']);
});

test('Kraken: nonces sempre a subir e um pedido privado de cada vez', async () => {
  const nonces = [];
  let running = 0;
  const routes = { ...kraken({}), [BALANCE]: async (u, o) => {
    assert.equal(++running, 1);
    const nonce = new URLSearchParams(o.body).get('nonce');
    nonces.push(Number(nonce));
    assert.equal(o.headers['API-Sign'], cripto.signKraken(BALANCE, nonce, o.body, CRED.secret));
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return ok({});
  } };
  const { fetch } = mock(routes);
  await Promise.all(Array.from({ length: 5 }, () => cripto.loadKraken(CRED, { fetch, rates: RATES, now: () => 1000 })));
  assert.equal(nonces.length, 5);
  nonces.reduce((a, b) => { assert.ok(b > a); return b; });
});

test('erros claros, sem chave, segredo nem assinatura', async () => {
  const leaky = `${CRED.key} ${CRED.secret} signature=abc`;
  const b = (r) => () => cripto.loadBinance(CRED, { rates: RATES, fetch: mock(binance({ [ACCOUNT]: r })).fetch });
  const k = (r) => () => cripto.loadKraken(CRED, { rates: RATES, fetch: mock({ ...kraken({}), [BALANCE]: r }).fetch });
  const kErr = (e) => k({ error: [e, leaky] });
  const throwing = (e) => async () => { throw e; };
  const timeout = Object.assign(new Error(leaky), { name: 'TimeoutError' });
  const cases = [
    [b(reply({ code: -2008, msg: leaky }, 400)), /não reconhece esta chave/], [b(reply({ code: -2014, msg: leaky }, 401)), /não reconhece esta chave/],
    [b(reply({ code: -1022, msg: leaky }, 400)), /segredo não corresponde/], [b(reply({ code: -2015, msg: leaky }, 401)), /limitada por IP/],
    [b(reply(leaky, 451)), /região/], [b(reply(leaky, 403)), /região/], [b(reply(leaky, 429)), /limite de pedidos/], [b(reply(leaky)), /inesperada/],
    [b(throwing(timeout)), /demorou/], [b(throwing(new TypeError(leaky))), /Não foi possível ligar/],
    [kErr('EAPI:Invalid key'), /não reconhece esta chave/], [kErr('EAPI:Invalid signature'), /segredo não corresponde/], [kErr('EGeneral:Permission denied'), /Query Funds/],
    [kErr('EAPI:Rate limit exceeded'), /limite de pedidos/], [kErr('EAPI:Invalid nonce'), /nonce/], [kErr('EService:Unavailable'), /indisponível/], [kErr('EOther:x'), /recusou/],
    [k(reply(leaky, 403)), /região/], [k(throwing(timeout)), /demorou/],
    [() => cripto.loadKraken({ ...CRED, secret: 'não é base64' }, {}), /segredo não corresponde/],
    [() => cripto.loadBinance({ ...CRED, key: 'chave\nfalsa' }, {}).then(), /não reconhece esta chave/],
  ];
  for (const [run, message] of cases) {
    await assert.rejects(async () => run(), (e) => {
      assert.match(e.message, message);
      assert.ok(!new RegExp(`${CRED.key}|${CRED.secret}|signature`).test(`${e.message} ${e.stack} ${JSON.stringify(e)}`), e.message);
      assert.equal(e.cause, undefined);
      return true;
    });
  }
});

// ---------- Leituras guardadas ----------
const K = { id: 'k1', ...CRED };
function store(routes, file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'moneta-cripto-')), 'cripto-cache.json')) {
  const clock = { t: Date.parse('2026-12-01T10:00:00Z') }, m = mock(routes), warnings = [];
  const s = cripto.open({ file, fetch: m.fetch, getRates: async () => RATES, now: () => clock.t, log: { warn: (...a) => warnings.push(a.join(' ')) } });
  return { s, clock, file, routes, warnings, reads: () => m.calls.filter((c) => [ACCOUNT, BALANCE].includes(c.path)).length };
}

test('guarda 5 minutos, partilha o pedido em curso e "atualizar" lê outra vez', async () => {
  const x = store(binance({ [ACCOUNT]: spot({ BTC: 1 }) }));
  const [a, b] = await Promise.all([x.s.get('binance', K), x.s.get('binance', K)]);
  assert.equal(a, b); assert.equal(x.reads(), 1);
  assert.deepEqual([a.id, a.name, a.at, a.totalEUR, a.stale], ['binance', 'Binance', '2026-12-01T10:00:00.000Z', 40000, undefined]);
  x.clock.t += 60_000; await x.s.get('binance', K); assert.equal(x.reads(), 1);
  await x.s.get('binance', K, true); assert.equal(x.reads(), 2);
  x.clock.t += 5 * 60_000; await x.s.get('binance', K); assert.equal(x.reads(), 3);
});

test('uma falha mostra a última leitura, também depois de reiniciar, e só para a mesma ligação', async () => {
  const x = store(kraken({ XXBT: '1' }));
  await x.s.get('kraken', K);
  assert.ok(!fs.readFileSync(x.file, 'utf8').includes(CRED.key) && !fs.readFileSync(x.file, 'utf8').includes(CRED.secret));
  const down = { ...kraken({}), [BALANCE]: () => { throw new TypeError('x'); } };
  const y = store(down, x.file), r = await y.s.get('kraken', K);
  assert.equal(r.stale, true); assert.equal(r.totalEUR, 40000); assert.match(r.error, /ligar à Kraken/);
  await y.s.get('kraken', K); assert.equal(y.reads(), 1);
  y.clock.t += 2 * 60_000; await y.s.get('kraken', K); assert.equal(y.reads(), 2);
  const other = await store(down, x.file).s.get('kraken', { ...K, id: 'k2' });
  assert.deepEqual(Object.keys(other), ['id', 'name', 'error']);
  fs.writeFileSync(x.file, '{estragado');
  assert.ok((await store(down, x.file).s.get('kraken', K)).error);
});

test('respeita o Retry-After, mesmo ao carregar em atualizar', async () => {
  const x = store(binance({ [ACCOUNT]: () => reply('', 418, { 'retry-after': '7200' }) }));
  await x.s.get('binance', K);
  x.clock.t += 7_199_000; assert.match((await x.s.get('binance', K, true)).error, /120 minutos/); assert.equal(x.reads(), 1);
  x.clock.t += 1000; await x.s.get('binance', K); assert.equal(x.reads(), 2);
});

test('limite de pedidos numa leitura opcional: mantém os saldos e espera', async () => {
  const x = store(binance({ [ACCOUNT]: spot({ BTC: 1 }), [FLEX]: () => reply('', 429) }));
  const r = await x.s.get('binance', K);
  assert.deepEqual(r.missing, ['earn']); assert.equal(r.error, undefined);
  x.clock.t += 14 * 60_000; await x.s.get('binance', K, true); assert.equal(x.reads(), 1);
});

test('mudar a chave a meio do pedido não guarda os saldos da conta antiga', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const x = store({ ...binance({ [ACCOUNT]: async () => { await gate; return spot({ BTC: 1 }); } }), ...kraken({ ZEUR: '5' }) });
  await x.s.get('kraken', K);
  const old = x.s.get('binance', K);
  x.s.reset('binance');
  release();
  const r = await old;
  assert.ok(r.error && !r.items);
  const saved = JSON.parse(fs.readFileSync(x.file, 'utf8'));
  assert.deepEqual(Object.keys(saved), ['kraken']);
  assert.equal((await x.s.get('kraken', K)).totalEUR, 5);
  assert.equal(x.reads(), 2);
});

test('resultado do teste de ligação', async () => {
  const x = store(kraken({ XXBT: '1', ZEUR: '10', 'SOL.T': '1' }));
  assert.deepEqual(await x.s.test('kraken', CRED), { positions: 2, value: 40000, cash: 10, currency: 'EUR', account: null, unpriced: 1, missing: [] });
});

test('se só o Earn falhar, fica a leitura completa anterior durante um dia', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'moneta-')), 'cripto-cache.json');
  const routes = binance({ [ACCOUNT]: spot({ BTC: 1 }), [LOCKED]: rows({ asset: 'BTC', amount: '1' }) });
  let t = Date.parse('2026-12-01T10:00:00Z');
  const s = cripto.open({ file, fetch: mock(routes).fetch, getRates: async () => RATES, now: () => t }), k = { id: 'k1', ...CRED };
  assert.equal((await s.get('binance', k)).totalEUR, 80000);
  routes[LOCKED] = () => reply({ code: -1 }, 500);
  t += 3600_000;
  const kept = await s.get('binance', k);
  assert.equal(kept.totalEUR, 80000); assert.equal(kept.stale, true); assert.match(kept.error, /Earn/);
  assert.equal(kept.at, '2026-12-01T10:00:00.000Z');
  t += 24 * 3600_000;
  const partial = await s.get('binance', k);
  assert.equal(partial.totalEUR, 40000); assert.deepEqual(partial.missing, ['earn']); assert.equal(partial.error, undefined);
});
