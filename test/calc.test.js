'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dividendTax, pprCap, pprDeductionLeft, projectGrowth, xirr, benchmarkValue, estimateDividends } = require('../lib/calc');

test('dividendTax: credit below Portuguese tax', () => {
  const r = dividendTax({ gross: 100, withheldAbroad: 15 });
  assert.equal(r.portugueseTax, 28);
  assert.equal(r.foreignTaxCredit, 15);
  assert.equal(r.toPay, 13);
  assert.equal(r.netAfterAllTax, 72);
});

test('dividendTax: credit capped at Portuguese tax', () => {
  const r = dividendTax({ gross: 100, withheldAbroad: 35 });
  assert.equal(r.foreignTaxCredit, 28);
  assert.equal(r.toPay, 0);
  assert.equal(r.unusedWithholding, 7);
});

test('dividendTax: rejects negative input', () => {
  assert.throws(() => dividendTax({ gross: -1 }));
});

test('pprCap by age', () => {
  assert.equal(pprCap(34), 400);
  assert.equal(pprCap(35), 350);
  assert.equal(pprCap(50), 350);
  assert.equal(pprCap(51), 300);
  assert.equal(pprCap(null), null);
});

test('pprDeductionLeft', () => {
  const r = pprDeductionLeft({ contributions: 1000, age: 30 });
  assert.equal(r.deductionSoFar, 200);
  assert.equal(r.remainingDeduction, 200);
  assert.equal(r.contributionToReachCap, 1000);
  const full = pprDeductionLeft({ contributions: 3000, age: 40 });
  assert.equal(full.deductionSoFar, 350);
  assert.equal(full.remainingDeduction, 0);
  assert.equal(full.contributionToReachCap, 0);
  assert.equal(pprDeductionLeft({ contributions: 100, age: null }).remainingDeduction, null);
});

test('projectGrowth: zero rate', () => {
  const r = projectGrowth({ initial: 1000, monthly: 100, annualRatePct: 0, years: 2 });
  assert.equal(r.finalValue, 3400);
  assert.equal(r.gains, 0);
  assert.equal(r.yearly.length, 2);
});

test('projectGrowth: compounding matches annual rate', () => {
  const r = projectGrowth({ initial: 1000, monthly: 0, annualRatePct: 10, years: 1 });
  assert.equal(r.finalValue, 1100);
});

test('xirr: one deposit, 10% after one year', () => {
  const r = xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1100 }]);
  assert.ok(Math.abs(r - 0.1) < 1e-6);
});

test('xirr: second deposit weighs less time', () => {
  // 1000 a 1 de janeiro, 1000 a 1 de julho, 2150 no fim do ano: TIR acima de 7,5% simples
  const r = xirr([
    { date: '2025-01-01', amount: -1000 }, { date: '2025-07-02', amount: -1000 }, { date: '2026-01-01', amount: 2150 },
  ]);
  assert.ok(r > 0.095 && r < 0.105, String(r));
});

test('xirr: losses give a negative rate', () => {
  const r = xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 800 }]);
  assert.ok(Math.abs(r + 0.2) < 1e-6);
});

test('xirr: no solution without both signs', () => {
  assert.equal(xirr([{ date: '2025-01-01', amount: -1000 }]), null);
  assert.equal(xirr([]), null);
});

test('benchmarkValue: deposits and a withdrawal', () => {
  const prices = [
    { date: '2025-01-02', close: 100 }, { date: '2025-06-02', close: 200 }, { date: '2026-01-02', close: 250 },
  ];
  // 1000 a 100 = 10 un.; 1000 a 200 (dia útil seguinte) = 5 un.; levanta 500 a 250 = −2 un.; ficam 13 × 250
  const r = benchmarkValue([
    { date: '2025-01-02', amount: 1000 }, { date: '2025-05-31', amount: 1000 }, { date: '2026-01-02', amount: -500 },
  ], prices);
  assert.equal(r.value, 3250);
  assert.equal(r.priceDate, '2026-01-02');
  assert.equal(r.startsLate, false);
});

test('benchmarkValue: deposit before the index existed is flagged', () => {
  const r = benchmarkValue([{ date: '2018-01-01', amount: 100 }], [{ date: '2019-01-01', close: 50 }]);
  assert.equal(r.startsLate, true);
  assert.equal(r.value, 100);
});

const pay = (date, ticker, net, qty, gross = net, withheld = 0) => ({ date, ticker, net, gross, withheld, qty });

test('estimateDividends: repeats last-year months at latest per-share value', () => {
  const r = estimateDividends(
    [pay('2026-02-10', 'A', 1, 10, 1.2, 0.2), pay('2026-05-10', 'A', 2, 10, 2.4, 0.4), pay('2025-11-10', 'A', 9, 10)],
    [{ ticker: 'A', quantity: 20 }], '2026-12-01');
  assert.deepEqual(r, [
    { ym: '2027-02', ticker: 'A', net: 4, gross: 4.8, withheld: 0.8 },
    { ym: '2027-05', ticker: 'A', net: 4, gross: 4.8, withheld: 0.8 },
  ]);
});

test('estimateDividends: current month counts, unless already received', () => {
  const p = [pay('2025-12-05', 'A', 1, 1), pay('2026-06-05', 'A', 1, 1)];
  assert.deepEqual(estimateDividends(p, [{ ticker: 'A', quantity: 1 }], '2026-12-01').map((e) => e.ym), ['2026-12', '2027-06']);
  const got = estimateDividends([...p, pay('2026-12-02', 'A', 1, 1)], [{ ticker: 'A', quantity: 1 }], '2026-12-20');
  assert.deepEqual(got.map((e) => e.ym), ['2027-06']);
});

test('estimateDividends: two payments in one month stay separate', () => {
  const r = estimateDividends([pay('2026-05-02', 'N', 1, 2), pay('2026-05-20', 'N', 3, 2)], [{ ticker: 'N', quantity: 4 }], '2026-12-01');
  assert.deepEqual(r.map((e) => [e.ym, e.net]), [['2027-05', 6], ['2027-05', 6]]);
});

test('estimateDividends: missing qty uses the payment as is', () => {
  const r = estimateDividends([pay('2026-03-01', 'A', 5, null)], [{ ticker: 'A', quantity: 100 }], '2026-12-01');
  assert.equal(r[0].net, 5);
});

test('estimateDividends: months fallback with unknown value, sold tickers ignored', () => {
  const r = estimateDividends([pay('2026-03-01', 'S', 5, 1), pay('2024-01-01', 'M', 5, 1)],
    [{ ticker: 'S', quantity: 0 }, { ticker: 'M', quantity: 3, months: [0, 11] }], '2026-12-01');
  assert.deepEqual(r, [
    { ym: '2026-12', ticker: 'M', net: null, gross: null, withheld: null },
    { ym: '2027-01', ticker: 'M', net: null, gross: null, withheld: null },
  ]);
});
