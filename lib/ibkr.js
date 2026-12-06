// Histórico da Interactive Brokers (relatório Flex em XML): operações, dividendos e juros.
// Um relatório cobre no máximo 365 dias, por isso as linhas acumulam-se num ficheiro, por conta.
const files = require('./files');
const { convert } = require('./tax');

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const xmlText = (s) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (m, e) => e[0] === '#'
  ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : XML_ENT[e.toLowerCase()]);
const xmlAttrs = (tag) => Object.fromEntries([...tag.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], xmlText(m[2])]));

const ATTRS = '(?:\\s(?:[^">]|"[^"]*")*?)?';
const tags = (xml, name) => [...xml.matchAll(new RegExp(`<${name}(${ATTRS})/?>`, 'g'))].map((m) => xmlAttrs(m[1] || ''));
// Interior de uma secção: null se não existir, '' se vier vazia
function inner(xml, name) {
  const m = new RegExp(`<${name}${ATTRS}(?:/>|>([\\s\\S]*?)</${name}>)`).exec(xml);
  return m ? m[1] || '' : null;
}

// 20260115, 20260115;103000, 2026-01-15, 2026-01-15, 10:30:00
function day(s) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?!\d)/.exec(String(s || '').trim());
  return m && Number.isFinite(Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`)) ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function num(s) {
  const t = String(s ?? '').trim();
  const n = Number(/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, '') : t);
  if (!Number.isFinite(n)) throw new Error(`valor inesperado no relatório da IBKR: "${t.slice(0, 30)}"`);
  return n;
}
const firstDay = (...list) => list.map(day).find(Boolean) || null;

const level = (r) => (r.levelOfDetail || '').toUpperCase();
const some = (rows, field) => rows.some((r) => r[field] !== undefined);

// Linhas úteis de cada secção, sem contar duas vezes os subtotais e os lotes.
// null: a secção não está no relatório, ou não traz os campos precisos.
const RAW = {
  trades(xml) {
    const body = inner(xml, 'Trades');
    if (body == null) return null;
    const all = tags(body, 'Trade'), orders = tags(body, 'Order');
    let rows = all.filter((r) => !level(r) || level(r) === 'EXECUTION');
    if (!rows.length) rows = [...all.filter((r) => level(r) === 'ORDER'), ...orders];
    if (!rows.length) return all.length || /<\w/.test(body) ? null : [];
    const dated = rows.every((r) => firstDay(r.tradeDate, r.dateTime, r.reportDate));
    return dated && some(rows, 'fifoPnlRealized') ? rows : null;
  },
  cash(xml) {
    const body = inner(xml, 'CashTransactions');
    if (body == null) return null;
    const all = tags(body, 'CashTransaction');
    let rows = all.filter((r) => !level(r) || level(r) === 'DETAIL');
    if (!rows.length) rows = all.filter((r) => level(r) === 'SUMMARY');
    if (!rows.length) return all.length ? null : [];
    const dated = rows.every((r) => firstDay(r.settleDate, r.dateTime, r.reportDate));
    return dated && some(rows, 'amount') && some(rows, 'type') ? rows : null;
  },
};
const SECTIONS = Object.keys(RAW);

const ISIN = /\(([A-Z]{2}[A-Z0-9]{9}\d)\)/;
function common(r, base) {
  const fx = num(r.fxRateToBase);
  return { id: r.transactionID || null, ccy: r.currency || base, fx: fx > 0 ? fx : null, base,
    conid: r.conid || null, isin: r.isin || null, symbol: r.symbol || null, text: r.description || '' };
}
const ROW = {
  trades: (r, base) => ({ ...common(r, base), date: firstDay(r.tradeDate, r.dateTime, r.reportDate), report: firstDay(r.reportDate, r.tradeDate, r.dateTime),
    asset: r.assetCategory || null, side: (r.buySell || '').toUpperCase(), codes: [r.openCloseIndicator, r.notes].filter(Boolean).join(';').toUpperCase(),
    qty: num(r.quantity), price: num(r.tradePrice), pnl: num(r.fifoPnlRealized), fee: -num(r.ibCommission), feeCcy: r.ibCommissionCurrency || null }),
  cash: (r, base) => {
    const c = common(r, base);
    return { ...c, isin: c.isin || ISIN.exec(c.text)?.[1] || null, date: firstDay(r.settleDate, r.dateTime, r.reportDate),
      report: firstDay(r.reportDate, r.dateTime, r.settleDate), type: r.type || '', amount: num(r.amount), action: r.actionID || null };
  },
};

const isForex = (r) => r.asset === 'CASH' || (r.asset === null && /^[A-Z]{3}\.[A-Z]{3}$/.test(r.symbol || ''));
const statements = (xml) => [...xml.matchAll(new RegExp(`<FlexStatement(\\s(?:[^">]|"[^"]*")*?)(?:/>|>([\\s\\S]*?)</FlexStatement>)`, 'g'))]
  .map((m) => ({ attrs: xmlAttrs(m[1]), body: m[2] || '' }));

const missingIn = (bodies) => SECTIONS.filter((s) => bodies.every((b) => RAW[s](b) === null));
const missingSections = (xml) => missingIn(statements(xml).map((s) => s.body));

// Moeda base: a da informação da conta ou a das linhas com câmbio 1
function baseCurrency(body) {
  const info = tags(body, 'AccountInformation')[0];
  if (info?.currency) return info.currency;
  const ones = ['OpenPosition', 'Trade', 'CashTransaction'].flatMap((t) => tags(body, t)).filter((r) => r.currency && Number(r.fxRateToBase) === 1).map((r) => r.currency);
  return ones.includes('EUR') ? 'EUR' : ones[0] || 'EUR';
}

// [{ account, opened, from, to, trades: linhas | null, cash: linhas | null }]
function parseStatements(xml) {
  const list = statements(xml);
  const bases = {};
  for (const { attrs, body } of list) if (!bases[attrs.accountId] || tags(body, 'AccountInformation')[0]?.currency) bases[attrs.accountId] = baseCurrency(body);
  return list.map(({ attrs, body }) => {
    const base = bases[attrs.accountId];
    const out = { account: attrs.accountId || 'desconhecida', opened: day(tags(body, 'AccountInformation')[0]?.dateOpened) };
    for (const s of SECTIONS) out[s] = RAW[s](body)?.map((r) => ROW[s](r, base)).filter((r) => !isForex(r)) ?? null;
    const dates = SECTIONS.flatMap((s) => out[s] || []).map((r) => r.report).sort();
    out.from = day(attrs.fromDate) || dates[0] || null;
    out.to = day(attrs.toDate) || dates[dates.length - 1] || null;
    return out;
  });
}

// ---------- Juntar extratos ----------
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
// Primeiro dia que falta depois de `d`: os fins de semana não têm movimentos
function nextNeeded(d) {
  let n = addDays(d, 1);
  while ([0, 6].includes(new Date(n + 'T00:00:00Z').getUTCDay())) n = addDays(n, 1);
  return n;
}
function joinRanges(ranges) {
  const out = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0].localeCompare(b[0]))) {
    const prev = out[out.length - 1];
    if (prev && from <= nextNeeded(prev[1])) { if (to > prev[1]) prev[1] = to; } else out.push([from, to]);
  }
  return out;
}

function mergeSection(old = { rows: [], ranges: [] }, rows, from, to) {
  const inside = (r) => r.report >= from && r.report <= to;
  const ids = new Set(rows.map((r) => r.id).filter(Boolean));
  // Sem data de registo, uma correção pode trazer uma data fora do período: compara a linha inteira
  const strays = new Set(rows.filter((r) => !r.id && !inside(r)).map((r) => JSON.stringify(r)));
  const kept = old.rows.filter((r) => !inside(r) && !(r.id && ids.has(r.id)) && !strays.has(JSON.stringify(r)));
  return { rows: [...kept, ...rows].sort((a, b) => a.report.localeCompare(b.report)), ranges: joinRanges([...old.ranges, [from, to]]) };
}

const emptyHistory = () => ({ v: 1, accounts: {}, keys: {} });
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validHistory = (h) => obj(h.accounts) && obj(h.keys) && Object.values(h.keys).every(Array.isArray)
  && Object.values(h.accounts).every((a) => obj(a) && SECTIONS.every((s) => a[s] === undefined || (Array.isArray(a[s]?.rows) && Array.isArray(a[s].ranges))));

// Junta um relatório ao histórico; devolve um histórico novo
function mergeReport(history, xml, keyId) {
  const list = parseStatements(xml).sort((a, b) => String(a.from).localeCompare(String(b.from)));
  if (!list.length) throw new Error('O relatório da IBKR veio sem extratos.');
  const accounts = { ...history.accounts };
  const ids = [...new Set(list.map((s) => s.account))];
  for (const id of ids) {
    const mine = list.filter((s) => s.account === id), acc = { ...accounts[id] };
    for (const st of mine) {
      if (st.opened) acc.opened = st.opened;
      if (st.from && st.to) for (const s of SECTIONS) if (st[s]) acc[s] = mergeSection(acc[s], st[s], st.from, st.to);
    }
    acc.missing = SECTIONS.filter((s) => mine.every((st) => st[s] === null));
    accounts[id] = acc;
  }
  return { ...history, accounts, keys: { ...history.keys, [keyId]: ids } };
}

// O que falta no relatório e o período seguido que as contas da chave têm coberto
function coverage(history, keyId, since, sections = SECTIONS) {
  const accs = (history?.keys[keyId] || []).map((id) => history.accounts[id]).filter(Boolean);
  const missing = sections.filter((s) => accs.some((a) => (a.missing || []).includes(s)));
  const spans = accs.flatMap((a) => sections.filter((s) => !missing.includes(s) && a[s]?.ranges.length).map((s) => ({ a, r: a[s].ranges[a[s].ranges.length - 1] })));
  const from = spans.map((x) => x.r[0]).sort().pop() || null, to = spans.map((x) => x.r[1]).sort()[0] || null;
  // Uma conta aberta a meio do ano não tem nada antes da abertura
  const partial = spans.some(({ a, r }) => r[0] > since && !(a.opened && r[0] <= a.opened));
  return { missing, from, to, partial };
}

// ---------- Vendas, dividendos e juros em euros ----------
const sameSecurity = (a, b) => (a.conid && b.conid ? a.conid === b.conid : a.isin && b.isin ? a.isin === b.isin : Boolean(a.symbol) && a.symbol === b.symbol);
const hasSecurity = (r) => Boolean((r.conid && r.conid !== '0') || r.isin || r.symbol);
const tickerOf = (r) => 'ibkr:' + (r.conid || r.symbol || r.isin || '?');
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);

// Ações = bruto / valor por ação. Uma anulação traz o valor por ação antigo: conta por valor e fica a maior.
function sharesOf(rows) {
  const byRate = {};
  for (const r of rows) {
    const m = /\b([A-Z]{3})\s+(\d*\.?\d+)\s+PER\s+SHARE/i.exec(r.text);
    if (!m || m[1].toUpperCase() !== r.ccy || !(Number(m[2]) > 0)) return null;
    byRate[Number(m[2])] = (byRate[Number(m[2])] || 0) + r.amount / Number(m[2]);
  }
  const qty = Math.round(Math.max(0, ...Object.values(byRate)) * 1e4) / 1e4;
  return qty > 0 ? qty : null;
}

function items(history, keyId, rates) {
  const accs = (history?.keys[keyId] || []).map((id) => history.accounts[id]).filter(Boolean);
  const noRate = new Set();
  const eur = (n, r, ccy = r.ccy) => {
    if (!n) return 0;
    const v = r.fx && ccy === r.ccy ? convert(n * r.fx, r.base, 'EUR', rates) : convert(n, ccy, 'EUR', rates);
    if (v == null) { noRate.add(r.fx && ccy === r.ccy ? r.base : ccy); return 0; }
    return v;
  };
  // O que foi lançado e anulado na mesma moeda dá zero, mesmo com câmbios de dias diferentes
  const netOf = (rows) => sum([...new Set(rows.map((r) => r.ccy))], (c) => {
    const same = rows.filter((r) => r.ccy === c);
    return Math.abs(sum(same, (r) => r.amount)) < 0.005 ? 0 : sum(same, (r) => eur(r.amount, r));
  });
  const out = { sales: [], dividends: [], interest: [], noRate };
  for (const acc of accs) {
    const trades = acc.trades?.rows || [], cash = acc.cash?.rows || [];
    const nameOf = (r) => trades.find((t) => t.text && sameSecurity(t, r))?.text || r.symbol || r.isin || '?';

    for (const t of trades) {
      const codes = t.codes.split(/[;,\s]+/);
      const opening = codes.includes('O') && !codes.includes('C');
      if (!t.pnl && !(t.side.startsWith('SELL') && !opening)) continue;
      out.sales.push({ broker: 'ibkr', date: t.date, ticker: tickerOf(t), short: t.symbol || t.isin || '?', name: t.text || t.symbol || '?',
        qty: Math.abs(t.qty), pnlEUR: eur(t.pnl, t), feesEUR: eur(t.fee, t, t.feeCcy || t.ccy) });
    }

    const kind = (r) => {
      const t = r.type.trim().toLowerCase();
      return t === 'dividends' || /^payments? in lieu of dividends?$/.test(t) ? 'dividend' : /withholding/.test(t) ? 'tax'
        : t === 'broker interest received' || t === 'bond interest received' ? 'interest' : null;
    };
    const of = (k) => cash.filter((r) => kind(r) === k);
    const groups = [];
    const start = (r) => { const g = { key: r, date: r.date, days: new Set([r.date]), rows: [], taxes: [] }; groups.push(g); return g; };
    const byAction = (r) => r.action && groups.find((g) => g.key.action === r.action && sameSecurity(g.key, r));
    const byDay = (r, ok = () => true) => groups.find((g) => g.days.has(r.date) && sameSecurity(g.key, r) && ok(g));
    const gross = (g) => sum(g.rows, (r) => r.amount);
    // Primeiro os pagamentos, depois as anulações, para cada anulação encontrar o seu
    const divs = of('dividend');
    for (const r of divs.filter((x) => x.amount >= 0)) (byAction(r) || byDay(r, (g) => !r.action || !g.key.action) || start(r)).rows.push(r);
    for (const r of divs.filter((x) => x.amount < 0)) {
      const exact = (g) => Math.abs(gross(g) + r.amount) < 0.005;
      const g = byAction(r) || byDay(r, exact) || byDay(r) || groups.findLast((g) => sameSecurity(g.key, r) && g.date < r.date && exact(g)) || start(r);
      g.rows.push(r); g.days.add(r.date);
    }
    const interest = of('interest');
    for (const r of interest) out.interest.push({ broker: 'ibkr', date: r.date, amountEUR: eur(r.amount, r), withheldEUR: 0 });
    for (const r of of('tax')) {
      const g = hasSecurity(r) && (byAction(r) || byDay(r, (x) => gross(x) > 0.005) || byDay(r));
      if (g) g.taxes.push(r);
      else if (!hasSecurity(r) || interest.some((x) => hasSecurity(x) && sameSecurity(x, r))) out.interest.push({ broker: 'ibkr', date: r.date, amountEUR: 0, withheldEUR: -eur(r.amount, r) });
      else start(r).taxes.push(r); // correção de um dividendo que já não está no histórico
    }
    for (const g of groups) {
      const grossEUR = netOf(g.rows), withheld = 0 - netOf(g.taxes);
      // Anulados por completo, ou dividendos pagos por quem vendeu a descoberto
      if (grossEUR <= -0.005 || (Math.abs(grossEUR) < 0.005 && Math.abs(withheld) < 0.005)) continue;
      const isin = [...g.rows, ...g.taxes].find((r) => r.isin)?.isin || null;
      out.dividends.push({ broker: 'ibkr', date: g.date, ticker: tickerOf(g.key), conid: g.key.conid, isin, symbol: g.key.symbol,
        short: g.key.symbol || isin || '?', name: nameOf(g.key), qty: sharesOf(g.rows), correction: Math.abs(grossEUR) < 0.005,
        grossEUR, withheld, netEUR: grossEUR - withheld, portuguese: (isin || '').startsWith('PT') });
    }
  }
  return out;
}

// ---------- Ficheiro do histórico ----------
// Não se pode voltar a descarregar: um ficheiro danificado é posto de lado e um ilegível nunca é substituído
function openHistory(file, { log = console, readRetry } = {}) {
  let value = null;
  function get() {
    if (value) return value;
    const raw = files.readRaw(file, readRetry);
    const parsed = raw && files.parseObject(raw, validHistory);
    if (raw && !parsed) {
      log.warn(`[IBKR] o histórico estava danificado e ficou guardado em ${files.preserveDamaged(file, raw)}.`);
      files.writeAtomic(file, JSON.stringify(emptyHistory()));
    }
    return (value = parsed || emptyHistory());
  }
  function set(next) {
    get();
    files.writeAtomic(file, JSON.stringify(next));
    value = next;
  }
  return {
    get,
    add(xml, keyId) { set(mergeReport(get(), xml, keyId)); },
    // A chave passou a ter outro token: só volta a usar linhas depois de saber de que conta é
    forget(keyId) {
      if (!get().keys[keyId]) return;
      const { [keyId]: _, ...keys } = value.keys;
      value = { ...value, keys };
      set(value);
    },
  };
}

module.exports = { xmlAttrs, missingSections, parseStatements, emptyHistory, mergeReport, coverage, items, sameSecurity, openHistory };
