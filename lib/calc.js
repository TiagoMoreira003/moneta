'use strict';

const round = (n) => Math.round(n * 100) / 100;
const num = (v, name, { min = 0, max = Infinity } = {}) => {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} inválido`);
  return n;
};

const DIVIDEND_RATE = 0.28;

function dividendTax({ gross, withheldAbroad = 0, year } = {}) {
  const g = num(gross, 'gross');
  const w = num(withheldAbroad, 'withheldAbroad');
  const ptTax = g * DIVIDEND_RATE;
  const credit = Math.min(w, ptTax);
  return {
    year: year ?? null,
    gross: round(g),
    rate: DIVIDEND_RATE * 100,
    portugueseTax: round(ptTax),
    withheldAbroad: round(w),
    foreignTaxCredit: round(credit),
    unusedWithholding: round(w - credit),
    toPay: round(ptTax - credit),
    netAfterAllTax: round(g - w - (ptTax - credit)),
    note: 'Taxa autónoma de 28% (anexo J). O crédito por dupla tributação está limitado ao imposto português sobre esse rendimento e, na prática, à taxa da convenção (normalmente 15%). Pode optar-se pelo englobamento, tributado aos escalões do IRS; não calculado aqui.',
  };
}

function pprCap(age) {
  if (age == null) return null;
  return age < 35 ? 400 : age <= 50 ? 350 : 300;
}

function pprDeductionLeft({ contributions, age, year } = {}) {
  const c = num(contributions, 'contributions');
  const cap = pprCap(age);
  const soFar = cap == null ? c * 0.2 : Math.min(c * 0.2, cap);
  return {
    year: year ?? null,
    ageOnJan1: age ?? null,
    contributions: round(c),
    deductionSoFar: round(soFar),
    cap,
    remainingDeduction: cap == null ? null : round(cap - soFar),
    contributionToReachCap: cap == null ? null : round(Math.max(0, cap / 0.2 - c)),
    note: cap == null ? 'Idade desconhecida: preenche a data de nascimento em Definições para saber o limite (400, 350 ou 300 €).' : '20% das entregas do ano; conta para o limite global de deduções à coleta.',
  };
}

function projectGrowth({ initial = 0, monthly = 0, annualRatePct = 0, years } = {}) {
  const p0 = num(initial, 'initial');
  const m = num(monthly, 'monthly');
  const r = num(annualRatePct, 'annualRatePct', { min: -100, max: 100 });
  const y = num(years, 'years', { min: 1, max: 80 });
  const months = Math.round(y * 12);
  const mr = Math.pow(1 + r / 100, 1 / 12) - 1;
  let value = p0, contributed = p0;
  const points = [];
  for (let i = 1; i <= months; i++) {
    value = value * (1 + mr) + m;
    contributed += m;
    if (i % 12 === 0 || i === months) points.push({ year: round(i / 12), value: round(value), contributed: round(contributed) });
  }
  return {
    initial: round(p0), monthly: round(m), annualRatePct: r, years: y,
    finalValue: round(value), totalContributed: round(contributed), gains: round(value - contributed),
    yearly: points,
    note: 'Capitalização mensal à taxa equivalente da taxa anual; entregas no fim de cada mês; antes de impostos e comissões.',
  };
}

// Dias entre duas datas ('AAAA-MM-DD' ou ISO), em UTC para não depender da hora de verão
const DAY = 86_400_000;
const dayNum = (d) => Math.floor(Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / DAY);

// Taxa interna de rentabilidade anual (TIR, "money-weighted"): a taxa que põe a zero o valor atual
// dos fluxos. Na ótica do investidor: depósitos negativos, levantamentos e valor final positivos.
// Devolve null quando não há solução (por exemplo, só depósitos ou só levantamentos).
function xirr(flows) {
  const fl = (flows || []).filter((f) => Number.isFinite(f.amount) && f.amount !== 0 && Number.isFinite(dayNum(f.date)));
  if (!fl.some((f) => f.amount < 0) || !fl.some((f) => f.amount > 0)) return null;
  const d0 = Math.min(...fl.map((f) => dayNum(f.date)));
  const pts = fl.map((f) => ({ a: f.amount, t: (dayNum(f.date) - d0) / 365 }));
  const npv = (r) => pts.reduce((s, p) => s + p.a / Math.pow(1 + r, p.t), 0);
  // Bisseção: lenta mas não diverge, ao contrário de Newton com fluxos irregulares
  let lo = -0.9999, hi = 1;
  while (npv(hi) > 0 && hi < 1e6) hi *= 2;
  if (Math.sign(npv(lo)) === Math.sign(npv(hi))) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2, v = npv(mid);
    if (Math.abs(v) < 1e-9 || hi - lo < 1e-12) return mid;
    if (Math.sign(v) === Math.sign(npv(lo))) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// O que valeria hoje o mesmo dinheiro posto num índice nos mesmos dias.
// `moves`: depósitos positivos e levantamentos negativos; `prices`: [{ date, close }] por ordem.
// Cada movimento usa o fecho desse dia ou, se o mercado esteve fechado, o do dia útil seguinte.
function benchmarkValue(moves, prices) {
  const px = (prices || []).filter((p) => p.close > 0).map((p) => ({ d: dayNum(p.date), c: p.close }));
  if (!px.length) return null;
  const at = (d) => px.find((p) => p.d >= d) || px[px.length - 1];
  let units = 0, early = false;
  for (const m of [...moves].sort((a, b) => dayNum(a.date) - dayNum(b.date))) {
    const d = dayNum(m.date);
    if (d < px[0].d) early = true;
    units = Math.max(0, units + m.amount / at(d).c);
  }
  const last = px[px.length - 1];
  return { value: round(units * last.c), units, priceDate: new Date(last.d * DAY).toISOString().slice(0, 10), startsLate: early };
}

const ymShift = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + m - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};

// Dividendos esperados nos próximos 12 meses (o atual incluído), a partir dos pagos nos 12 meses anteriores.
// Cada mês pago repete-se um ano depois, ao último valor por ação vezes as ações de hoje.
// Sem pagamentos recentes, os meses de tickers.json dão uma estimativa sem valor (net null).
function estimateDividends(payments, holdings, todayIso) {
  const cur = String(todayIso).slice(0, 7);
  const from = ymShift(cur, -12);
  const out = [];
  for (const h of holdings || []) {
    if (!(h.quantity > 0)) continue;
    const pays = (payments || []).filter((p) => p.ticker === h.ticker && p.date).sort((a, b) => a.date.localeCompare(b.date));
    const paidNow = pays.some((p) => p.date.slice(0, 7) === cur);
    const recent = pays.filter((p) => { const ym = p.date.slice(0, 7); return ym >= from && ym < cur; });
    if (recent.length) {
      const last = pays[pays.length - 1];
      // Sem número de ações não há valor por ação: usa o último pagamento tal como foi
      const scale = (v) => (v == null ? null : round(last.qty > 0 ? (v / last.qty) * h.quantity : v));
      const amount = { net: scale(last.net), gross: scale(last.gross), withheld: scale(last.withheld) };
      for (const p of recent) {
        const ym = ymShift(p.date.slice(0, 7), 12);
        if (ym === cur && paidNow) continue;
        out.push({ ym, ticker: h.ticker, ...amount });
      }
    } else {
      for (const m of h.months || []) {
        let ym = `${cur.slice(0, 4)}-${String(m + 1).padStart(2, '0')}`;
        if (ym < cur) ym = ymShift(ym, 12);
        if (ym === cur && paidNow) continue;
        out.push({ ym, ticker: h.ticker, net: null, gross: null, withheld: null });
      }
    }
  }
  return out.sort((a, b) => a.ym.localeCompare(b.ym) || a.ticker.localeCompare(b.ticker));
}

module.exports = { dividendTax, pprCap, pprDeductionLeft, projectGrowth, xirr, benchmarkValue, estimateDividends, ymShift };
