// Binance e Kraken, só leitura: saldos e valor em euros. Nenhum pedido daqui mexe em ordens ou levantamentos.
const crypto = require('crypto');
const files = require('./files');
const { convert } = require('./tax');

const EXCHANGES = ['binance', 'kraken'];
const NAMES = { binance: 'Binance', kraken: 'Kraken' };
const HOSTS = { binance: 'https://api.binance.com', kraken: 'https://api.kraken.com' };
const TIMEOUT_MS = 15_000;
const TTL = 5 * 60_000;
const RETRY = 2 * 60_000;        // espera depois de uma falha
const RETRY_LIMIT = 15 * 60_000; // espera mínima depois de um limite de pedidos
const KEEP = 24 * 3600_000;      // até quando uma leitura completa vale mais do que uma nova incompleta
const MIN_AGE = 30_000;          // "atualizar" não repete pedidos mais novos do que isto
const CACHE_VERSION = 1;

const FIAT = new Set(('EUR USD GBP CHF JPY CAD AUD NZD SEK NOK DKK PLN CZK HUF RON BGN ISK TRY BRL MXN ARS COP CLP PEN ZAR INR IDR MYR PHP SGD '
  + 'HKD THB KRW CNY ILS AED UAH NGN KZT GEL GHS KES LKR UGX VND XOF').split(' '));
// Moedas por onde se passa para chegar a euros, por ordem de preferência
const HUBS = ['USDT', 'USDC', 'USD', 'BTC', 'XBT', 'ETH', 'BNB', 'FDUSD', 'SOL', 'GBP', 'TRY', 'JPY', 'BRL'];

const round = (n) => Math.round(n * 100) / 100;
const clean = (n) => Number(n.toPrecision(15)); // 0.1 + 0.2 = 0.3
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// ---------- Erros: mensagens próprias, nunca com o texto do pedido (pode levar a chave ou a assinatura) ----------
class CriptoError extends Error {
  constructor(message, { code = null, retryMs = 0 } = {}) { super(message); this.code = code; this.retryMs = retryMs; }
}
const unexpected = (name) => new CriptoError(`A ${name} deu uma resposta inesperada. Tenta daqui a pouco.`);
const invalidKey = (name) => new CriptoError(`A ${name} não reconhece esta chave. Confirma que a copiaste inteira e que não foi apagada.`);
const invalidSecret = (name) => new CriptoError(`O segredo não corresponde à chave da ${name}. Copia os dois outra vez.`);
const limited = (name, waitMs = 0) => {
  const retryMs = Math.max(RETRY_LIMIT, waitMs);
  return new CriptoError(`A ${name} atingiu o limite de pedidos. Tenta daqui a ${Math.ceil(retryMs / 60_000)} minutos.`, { retryMs });
};

function retryAfterMs(value) {
  if (!value) return 0;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return ms > 0 ? ms : 0;
}

async function request(fetch, name, url, options = {}) {
  let r, text;
  try {
    r = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    text = await r.text();
  } catch (e) {
    throw new CriptoError(e?.name === 'TimeoutError' || e?.name === 'AbortError'
      ? `A ${name} demorou demasiado a responder. Tenta daqui a pouco.`
      : `Não foi possível ligar à ${name}. Confirma a ligação à internet.`);
  }
  if (r.status === 429 || r.status === 418) throw limited(name, retryAfterMs(r.headers.get('retry-after')));
  let body = null;
  try { body = JSON.parse(text); } catch {}
  return { status: r.status, ok: r.ok, body };
}
function httpError(name, status) {
  if (status === 403 || status === 451) return new CriptoError(`A ${name} bloqueia o acesso a partir da tua região ou rede (HTTP ${status}).`);
  return new CriptoError(status >= 500 ? `A ${name} está com problemas (HTTP ${status}). Tenta daqui a pouco.` : `A ${name} recusou o pedido (HTTP ${status}).`);
}

const printable = (s) => /^[\x21-\x7e]+$/.test(s || '');
function checkCred(name, { key, secret }) {
  if (!printable(key)) throw invalidKey(name);
  if (!printable(secret)) throw invalidSecret(name);
}

// ---------- Preços ----------
// find(base, quote): último preço de um par exato, ou null. Devolve uma função que dá o preço em euros, ou null.
function eurPricer(find, rates = {}) {
  const known = new Map();
  const price = (asset, seen) => {
    if (asset === 'EUR') return 1;
    const fiat = FIAT.has(asset) ? convert(1, asset, 'EUR', rates) : null;
    if (fiat) return fiat;
    const direct = find(asset, 'EUR');
    if (direct) return direct;
    const inverse = find('EUR', asset); // EURUSDT diz quantos USDT vale um euro
    if (inverse) return 1 / inverse;
    for (const hub of HUBS) {
      if (seen.includes(hub)) continue;
      const p = find(asset, hub);
      const eur = p && price(hub, [...seen, hub]);
      if (eur) return p * eur;
    }
    return null;
  };
  return (asset) => {
    if (!known.has(asset)) known.set(asset, price(asset, [asset]));
    return known.get(asset);
  };
}

// Junta os saldos por ativo e avalia-os. entries: [{ asset, qty, earnQty }]
function valuate(entries, priceOf, show = (a) => a) {
  const sums = new Map();
  for (const { asset, qty, earnQty = 0 } of entries) {
    const s = sums.get(asset) || { qty: 0, earnQty: 0 };
    s.qty += qty; s.earnQty += earnQty;
    sums.set(asset, s);
  }
  const items = [], unpriced = [];
  for (const [asset, s] of sums) {
    const qty = clean(s.qty);
    if (!qty) continue;
    const price = priceOf(asset);
    if (!price) { unpriced.push({ asset: show(asset), qty }); continue; }
    items.push({ asset: show(asset), qty, price, value: round(qty * price), kind: FIAT.has(asset) ? 'dinheiro' : 'cripto', earnQty: clean(s.earnQty) });
  }
  items.sort((a, b) => b.value - a.value);
  const total = (list) => round(list.reduce((t, i) => t + i.value, 0));
  return { totalEUR: total(items), freeEUR: total(items.filter((i) => i.kind === 'dinheiro')), items, unpriced };
}

// ---------- Binance ----------
const signBinance = (query, secret) => crypto.createHmac('sha256', secret).update(query).digest('hex');

function binanceError(status, code) {
  const name = NAMES.binance;
  if (code === -1003) return limited(name);
  if (code === -2014 || code === -2008) return invalidKey(name);
  if (code === -1022) return invalidSecret(name);
  if (code === -1021) return new CriptoError('O relógio do teu computador não está certo e a Binance recusou o pedido. Acerta a hora e tenta outra vez.', { code });
  if (code === -2015 || code === -1002) return new CriptoError('A Binance recusou a chave. Confirma que ela ainda existe, que tem "Enable Reading" ligado e, se estiver limitada por IP, que o teu IP atual está na lista.');
  return httpError(name, status);
}

function binanceClient(cred, { fetch = globalThis.fetch, now = Date.now } = {}) {
  checkCred(NAMES.binance, cred);
  let offset = 0;
  const call = async (path, options) => {
    const { status, ok, body } = await request(fetch, NAMES.binance, HOSTS.binance + path, options);
    if (!ok) throw binanceError(status, body?.code);
    if (body === null) throw unexpected(NAMES.binance);
    return body;
  };
  const once = (method, path, params) => {
    const query = new URLSearchParams({ ...params, recvWindow: 10_000, timestamp: now() + offset }).toString();
    return call(`${path}?${query}&signature=${signBinance(query, cred.secret)}`, { method, headers: { 'X-MBX-APIKEY': cred.key } });
  };
  const signed = async (method, path, params = {}) => {
    try { return await once(method, path, params); } catch (e) {
      if (e.code !== -1021) throw e;
      const { serverTime } = await call('/api/v3/time');
      if (!Number.isFinite(serverTime)) throw e;
      offset = serverTime - now();
      return once(method, path, params);
    }
  };
  return { call, signed };
}

// Opções que têm de estar desligadas na chave, com o nome que têm no site da Binance
const BINANCE_FORBIDDEN = {
  enableWithdrawals: 'Enable Withdrawals', enableInternalTransfer: 'Enable Internal Transfer', permitsUniversalTransfer: 'Permits Universal Transfer',
  enableSpotAndMarginTrading: 'Enable Spot & Margin Trading', enableMargin: 'Enable Margin Loan, Repay & Transfer', enableFutures: 'Enable Futures',
  enableVanillaOptions: 'Enable European Options', enablePortfolioMarginTrading: 'Enable Portfolio Margin Trading', enableFixApiTrade: 'Enable FIX API Trading',
};
function checkBinancePermissions(r) {
  if (typeof r?.enableReading !== 'boolean') throw unexpected(NAMES.binance);
  if (!r.enableReading) throw new CriptoError('Esta chave não consegue ler a conta. Na Binance, em API Management, liga "Enable Reading".');
  const on = Object.keys(BINANCE_FORBIDDEN).filter((f) => r[f]).map((f) => `"${BINANCE_FORBIDDEN[f]}"`);
  if (on.length) throw new CriptoError(`Esta chave faz mais do que ler, por isso a Moneta não a aceita. Na Binance, em API Management, desliga ${on.join(', ')} e testa outra vez.`);
}

async function earnPositions(signed, kind) {
  const rows = [];
  for (let current = 1; current <= 100; current++) {
    const page = await signed('GET', `/sapi/v1/simple-earn/${kind}/position`, { current, size: 100 });
    if (!Array.isArray(page.rows)) throw unexpected(NAMES.binance);
    rows.push(...page.rows);
    if (!page.rows.length || rows.length >= num(page.total)) return rows;
  }
  throw unexpected(NAMES.binance);
}

// Uma posição flexível do Earn pode aparecer também na conta spot como LD<ativo> (LDUSDT).
// Se o Earn a trouxe, a linha LD cai; se não, conta como o ativo de base. LDO é uma moeda a sério: tem par próprio.
function binanceEntries({ spot, funding = [], flexible = [], locked = [] }, hasPrice, hasPair) {
  const entries = [], inEarn = new Set(flexible.filter((r) => num(r.totalAmount)).map((r) => r.asset));
  for (const b of spot) {
    const qty = num(b.free) + num(b.locked), base = /^LD./.test(b.asset) && !hasPair(b.asset) ? b.asset.slice(2) : null;
    if (base && inEarn.has(base)) continue;
    if (base && hasPrice(base)) entries.push({ asset: base, qty, earnQty: qty });
    else entries.push({ asset: b.asset, qty });
  }
  for (const b of funding) entries.push({ asset: b.asset, qty: num(b.free) + num(b.locked) + num(b.freeze) + num(b.withdrawing) });
  for (const r of flexible) entries.push({ asset: r.asset, qty: num(r.totalAmount), earnQty: num(r.totalAmount) });
  for (const r of locked) entries.push({ asset: r.asset, qty: num(r.amount), earnQty: num(r.amount) });
  return entries;
}

async function loadBinance(cred, { rates, ...deps } = {}, client = binanceClient(cred, deps)) {
  const { call, signed } = client;
  const account = await signed('GET', '/api/v3/account', { omitZeroBalances: 'true' });
  if (!Array.isArray(account.balances)) throw unexpected(NAMES.binance);
  let retryMs = 0;
  const optional = (job) => job.catch((e) => { retryMs = Math.max(retryMs, e.retryMs || 0); return null; });
  const readFunding = async () => {
    const list = await signed('POST', '/sapi/v1/asset/get-funding-asset');
    if (!Array.isArray(list)) throw unexpected(NAMES.binance);
    return list;
  };
  // Só pares em negociação: os retirados continuam na lista completa com um último preço que pode ter anos
  const [tickers, funding, flexible, locked] = await Promise.all([
    call('/api/v3/ticker/price?symbolStatus=TRADING'), optional(readFunding()),
    optional(earnPositions(signed, 'flexible')), optional(earnPositions(signed, 'locked')),
  ]);
  if (!Array.isArray(tickers)) throw unexpected(NAMES.binance);
  const prices = new Map(tickers.map((t) => [t.symbol, num(t.price)]));
  const find = (base, quote) => prices.get(base + quote) || null;
  const priceOf = eurPricer(find, rates);
  const hasPair = (asset) => ['EUR', ...HUBS].some((q) => find(asset, q));
  const entries = binanceEntries({ spot: account.balances, funding: funding || [], flexible: flexible || [], locked: locked || [] }, priceOf, hasPair);
  const missing = [...(funding ? [] : ['funding']), ...(flexible && locked ? [] : ['earn'])];
  return { value: { ...valuate(entries, priceOf), missing }, retryMs };
}

async function testBinance(cred, deps = {}) {
  const client = binanceClient(cred, deps);
  checkBinancePermissions(await client.signed('GET', '/sapi/v1/account/apiRestrictions'));
  return loadBinance(cred, deps, client);
}

// ---------- Kraken ----------
function signKraken(path, nonce, postData, secret) {
  const hash = crypto.createHash('sha256').update(nonce + postData).digest();
  return crypto.createHmac('sha512', Buffer.from(secret, 'base64')).update(path).update(hash).digest('base64');
}

let lastNonce = 0;
function nextNonce(now = Date.now) {
  lastNonce = Math.max(now(), lastNonce + 1);
  return String(lastNonce);
}

// A Kraken recusa um nonce menor do que o anterior: um pedido privado de cada vez por chave
const queues = new Map();
function inTurn(key, job) {
  const turn = (queues.get(key) || Promise.resolve()).then(job);
  const tail = turn.catch(() => {}).then(() => { if (queues.get(key) === tail) queues.delete(key); });
  queues.set(key, tail);
  return turn;
}

function krakenError(list) {
  const name = NAMES.kraken, has = (re) => list.some((e) => re.test(String(e)));
  if (has(/Rate limit|Too many requests|Temporary lockout|Throttled/i)) return limited(name);
  if (has(/Invalid key/i)) return invalidKey(name);
  if (has(/Invalid signature/i)) return invalidSecret(name);
  if (has(/Permission denied/i)) return new CriptoError('A chave da Kraken não tem permissão para ler os saldos. Liga "Query Funds" e, se a chave estiver limitada por IP, confirma que o teu IP atual está na lista.');
  if (has(/Invalid nonce/i)) return new CriptoError('A Kraken recusou a ordem dos pedidos (nonce). Cria uma chave só para a Moneta e confirma a hora do computador.');
  if (has(/^EService/i)) return new CriptoError('A Kraken está indisponível neste momento. Tenta daqui a pouco.');
  return new CriptoError('A Kraken recusou o pedido. Tenta daqui a pouco.');
}

async function krakenCall(fetch, path, options) {
  const { status, ok, body } = await request(fetch, NAMES.kraken, HOSTS.kraken + path, options);
  // Um HTTP 200 também pode trazer erros; os que começam por W são só avisos
  if (Array.isArray(body?.error) && body.error.some((e) => !/^W/.test(e))) throw krakenError(body.error);
  if (!ok) throw httpError(NAMES.kraken, status);
  if (!files.isObject(body?.result)) throw unexpected(NAMES.kraken);
  return body.result;
}

function krakenPrivate(cred, path, { fetch, now }) {
  return inTurn(cred.key, () => {
    const nonce = nextNonce(now), body = new URLSearchParams({ nonce }).toString();
    return krakenCall(fetch, path, { method: 'POST', body, headers: {
      'Content-Type': 'application/x-www-form-urlencoded', 'API-Key': cred.key, 'API-Sign': signKraken(path, nonce, body, cred.secret),
    } });
  });
}

// Nome na Kraken -> ativo de base. Os .T são ativos tokenizados, com preço próprio: ficam como estão,
// tal como qualquer sufixo que não se conheça.
const KRAKEN_EARN = new Set(['B', 'F', 'S', 'M', 'P']);
function krakenAsset(id, names) {
  const alt = (a) => names.get(a) || a;
  const [first, ...suffixes] = id.split('.');
  if (suffixes.some((s) => s !== 'HOLD' && !KRAKEN_EARN.has(s))) return { asset: alt(id.replace(/\.HOLD$/, '')), earn: false };
  const short = first.replace(/\d+$/, ''); // DOT28.S: DOT preso 28 dias
  const asset = alt(suffixes.includes('S') && !names.has(first) && names.has(short) ? short : first);
  return { asset: asset === 'ETH2' ? 'ETH' : asset, earn: suffixes.some((s) => KRAKEN_EARN.has(s)) };
}

// Os pares usam o nome interno ou o público de cada lado: XXBTZEUR, SOLEUR, USDTZUSD
function krakenFinder(ticker, names) {
  const ids = new Map();
  for (const [id, name] of names) if (name !== id) ids.set(name, id);
  const forms = (asset) => (ids.has(asset) ? [ids.get(asset), asset] : [asset]);
  return (base, quote) => {
    for (const q of forms(quote)) for (const b of forms(base)) {
      // RE + ZUSD escreve-se como REZ + USD: nesse caso o par é do outro ativo
      const prefix = q.endsWith(quote) ? q.slice(0, -quote.length) : '';
      if (prefix && names.has(b + prefix)) continue;
      const p = Object.hasOwn(ticker, b + q) ? num(ticker[b + q]?.c?.[0]) : 0;
      if (p > 0) return p;
    }
    return null;
  };
}

const KRAKEN_SHOW = { XBT: 'BTC', XDG: 'DOGE' };
async function loadKraken(cred, { rates, fetch = globalThis.fetch, now } = {}) {
  checkCred(NAMES.kraken, cred);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cred.secret)) throw invalidSecret(NAMES.kraken);
  const balances = await krakenPrivate(cred, '/0/private/BalanceEx', { fetch, now });
  const [assets, ticker] = await Promise.all([krakenCall(fetch, '/0/public/Assets'), krakenCall(fetch, '/0/public/Ticker')]);
  const names = new Map(Object.entries(assets).map(([id, a]) => [id, a.altname || id]));
  // `balance` já inclui o que está em ordens; o crédito não é do utilizador
  const entries = Object.entries(balances).map(([id, b]) => {
    const { asset, earn } = krakenAsset(id, names), qty = num(b?.balance);
    return { asset, qty, earnQty: earn ? qty : 0 };
  });
  return { value: { ...valuate(entries, eurPricer(krakenFinder(ticker, names), rates), (a) => KRAKEN_SHOW[a] || a), missing: [] }, retryMs: 0 };
}

const PARTS = { funding: 'a carteira Funding', earn: 'o Earn' };
// Se uma parte lida antes falha agora, o total desceria sem razão: fica a leitura anterior, durante um dia
function lostParts(old, value, t) {
  if (!old || t - Date.parse(old.at) > KEEP) return [];
  return value.missing.filter((m) => !old.missing.includes(m));
}

const LOAD = { binance: loadBinance, kraken: loadKraken };
const TEST = { binance: testBinance, kraken: loadKraken };

// ---------- Leituras guardadas ----------
// Cada leitura fica presa à ligação (keyId) que a fez. Uma falha mostra a última, marcada como antiga.
function open({ file, getRates = async () => ({ EUR: 1 }), fetch, now = Date.now, log = console }) {
  const states = {}; // exchange -> { keyId, value, at, until, limited, error, job }
  const fresh = (keyId, value = null) => ({ keyId, value, at: 0, until: 0, limited: false, error: null, job: null });
  const deps = async () => ({ rates: await getRates(), now, ...(fetch ? { fetch } : {}) });

  try {
    const raw = files.readRaw(file, { tries: 3, wait: 100 }), all = raw && files.parseObject(raw);
    for (const id of EXCHANGES) {
      const c = all?.[id];
      if (c?.v === CACHE_VERSION && c.keyId && Array.isArray(c.value?.items)) states[id] = fresh(c.keyId, c.value);
    }
  } catch (e) { log.warn('[cripto] não foi possível ler os saldos guardados:', e.code || e.message); }

  function persist() {
    const out = {};
    for (const id of EXCHANGES) if (states[id]?.value) out[id] = { v: CACHE_VERSION, keyId: states[id].keyId, value: states[id].value };
    try { files.writeAtomic(file, JSON.stringify(out)); } catch (e) { log.warn('[cripto] não foi possível guardar os saldos:', e.code || e.message); }
  }

  function view(id, s) {
    if (!s.value) return { id, name: NAMES[id], error: s.error };
    return s.error ? { ...s.value, stale: true, error: s.error } : s.value;
  }

  async function refresh(id, s, cred) {
    let result, error;
    try { result = await LOAD[id](cred, await deps()); } catch (e) {
      error = e instanceof CriptoError ? e : unexpected(NAMES[id]);
    }
    // A chave mudou a meio do pedido: estes saldos já não são da conta ligada
    if (states[id] !== s) return { id, name: NAMES[id], error: `A ligação da ${NAMES[id]} mudou. Atualiza a página.` };
    const at = now(), { retryMs } = error || result;
    const lost = result ? lostParts(s.value, result.value, at) : [];
    if (lost.length) {
      error = new CriptoError(`Não foi possível ler ${lost.map((m) => PARTS[m]).join(' nem ')} na ${NAMES[id]}. Tenta daqui a pouco.`);
      result = null;
    }
    Object.assign(s, { at, limited: retryMs > 0, error: error ? error.message : null, until: at + Math.max(retryMs, error ? RETRY : TTL) });
    if (result) {
      s.value = { id, name: NAMES[id], at: new Date(at).toISOString(), ...result.value };
      persist();
    }
    return view(id, s);
  }

  return {
    // k: a ligação ativa { id, key, secret }. Os pedidos em simultâneo partilham a mesma leitura.
    get(id, k, force = false) {
      let s = states[id];
      if (s?.keyId !== k.id) s = states[id] = fresh(k.id);
      if (s.job) return s.job;
      const t = now();
      if (t < s.until && (!force || s.limited || t - s.at < MIN_AGE)) return Promise.resolve(view(id, s));
      s.job = refresh(id, s, { key: k.key, secret: k.secret }).finally(() => { s.job = null; });
      return s.job;
    },
    async test(id, cred) {
      const { value } = await TEST[id](cred, await deps());
      return { positions: value.items.filter((i) => i.kind === 'cripto').length + value.unpriced.length,
        value: round(value.totalEUR - value.freeEUR), cash: value.freeEUR, currency: 'EUR', account: null, unpriced: value.unpriced.length, missing: value.missing };
    },
    reset(id) {
      if (!states[id]) return;
      delete states[id];
      persist();
    },
  };
}

module.exports = { EXCHANGES, NAMES, signBinance, signKraken, nextNonce, eurPricer, checkBinancePermissions, loadBinance, testBinance, loadKraken, krakenAsset, krakenFinder, open };
