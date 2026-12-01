'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dividendTax, pprCap, pprDeductionLeft, projectGrowth } = require('../lib/calc');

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
