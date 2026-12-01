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

module.exports = { dividendTax, pprCap, pprDeductionLeft, projectGrowth };
