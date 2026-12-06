// IRS dos investimentos (anexo J, taxa autónoma de 28%): contas puras, sem rede, para as duas corretoras.
const RATE = 0.28;
const CREDIT_MAX = 0.15; // crédito pelo imposto retido lá fora: a taxa típica das convenções

// Converte um valor de `from` para `to`. GBX (pence) é tratado como GBP/100.
function convert(amount, from, to, rates) {
  if (amount == null || isNaN(amount)) return null;
  if (from === 'GBX') { amount = amount / 100; from = 'GBP'; }
  if (from === to) return amount;
  const rf = rates[from], rt = rates[to];
  if (!rf || !rt) return null;
  return (amount / rf) * rt;
}

// Um dividendo da Trading 212 em euros: líquido recebido, bruto (do valor por ação) e o imposto retido na fonte.
// Partilhado pelo IRS e pelo calendário para os números nunca divergirem.
function t212Dividend(d, instr, rates) {
  const netEUR = d.amountEUR ?? (d.amount == null ? 0 : convert(d.amount, d.ccy || 'EUR', 'EUR', rates) ?? d.amount);
  const ccy = d.tickerCcy || instr[d.ticker]?.currencyCode;
  const grossRaw = d.grossPerShare && d.qty && ccy ? convert(d.grossPerShare * d.qty, ccy, 'EUR', rates) : null;
  const grossEUR = grossRaw != null && grossRaw >= netEUR ? grossRaw : netEUR;
  const withheld = Math.max(0, grossEUR - netEUR);
  const portuguese = (d.isin || '').startsWith('PT') || /_PT_/.test(d.ticker);
  return { netEUR, grossEUR, withheld, portuguese };
}

const INTEREST = new Set(['INTEREST_ON_FREE_CASH', 'LENDING_INTEREST']);
function t212Items(h, instr, rates) {
  const toEUR = (v, c) => (v == null ? 0 : convert(v, c || 'EUR', 'EUR', rates) ?? v);
  return {
    // Mais e menos-valias: o resultado de cada venda calculado pela Trading 212
    sales: h.orders.filter((o) => o.side === 'SELL').map((o) => ({ broker: 't212', date: o.date, ticker: o.ticker,
      short: instr[o.ticker]?.short || String(o.ticker || '').replace(/_.*$/, ''), name: o.name, qty: o.qty,
      pnlEUR: toEUR(o.pnl, o.pnlCcy), feesEUR: toEUR(o.fees, o.pnlCcy) })),
    dividends: h.dividends.map((d) => ({ broker: 't212', date: d.date, ...t212Dividend(d, instr, rates) })),
    // Juros do dinheiro parado (a Trading 212 paga sem reter imposto)
    interest: h.transactions.filter((t) => INTEREST.has(t.type)).map((t) => ({ broker: 't212', date: t.date, amountEUR: toEUR(t.amount, t.ccy), withheldEUR: 0 })),
  };
}

// Dividendos estrangeiros: 28% do bruto, menos o imposto retido lá fora (crédito até 15%).
// Dividendos portugueses (EDP, NOS…): a retenção em Portugal é definitiva, não há mais imposto a pagar.
function dividendDue({ grossEUR, withheld, portuguese }) {
  const credit = portuguese ? withheld : Math.min(withheld, grossEUR * CREDIT_MAX);
  return { credit, tax: portuguese ? 0 : Math.max(0, grossEUR * RATE - credit) };
}

// As datas sem hora não passam pelo fuso horário
const yearOf = (d) => (d ? d.length === 10 ? Number(d.slice(0, 4)) : new Date(d).getFullYear() : null);

// `sources`: [{ sales, dividends, interest }], uma por corretora. As perdas de uma abatem os ganhos da outra.
function estimate(year, sources) {
  const pick = (k) => sources.flatMap((s) => s[k]).filter((x) => yearOf(x.date) === year);
  const sumBy = (arr, k) => arr.reduce((s, x) => s + (x[k] || 0), 0);
  const sells = pick('sales').sort((a, b) => new Date(b.date) - new Date(a.date));
  const gains = sumBy(sells.filter((s) => s.pnlEUR > 0), 'pnlEUR');
  const losses = sumBy(sells.filter((s) => s.pnlEUR < 0), 'pnlEUR');
  const net = gains + losses;
  const divs = pick('dividends').map((d) => ({ ...d, ...dividendDue(d) }));
  const interest = pick('interest'), received = sumBy(interest, 'amountEUR');
  return {
    sales: { count: sells.length, gains, losses, net, fees: sumBy(sells, 'feesEUR'), tax: net > 0 ? net * RATE : 0,
      list: sells.slice(0, 40).map((s) => ({ broker: s.broker, date: s.date, ticker: s.ticker, short: s.short, name: s.name, qty: s.qty, pnl: s.pnlEUR })) },
    dividends: { count: divs.filter((d) => !d.correction).length, gross: sumBy(divs, 'grossEUR'), net: sumBy(divs, 'netEUR'), withheld: sumBy(divs, 'withheld'),
      credit: sumBy(divs, 'credit'), tax: sumBy(divs, 'tax'), ptGross: sumBy(divs.filter((d) => d.portuguese), 'grossEUR') },
    interest: { received, tax: received * RATE, withheld: sumBy(interest, 'withheldEUR') },
  };
}

module.exports = { convert, INTEREST, t212Dividend, t212Items, dividendDue, estimate };
