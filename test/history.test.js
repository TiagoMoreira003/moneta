'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { recordDay } = require('../lib/history');

const yesterday = { date: '2026-03-09', net: 900 };
const today = { date: '2026-03-10', net: 1000 };
const read = { totalEUR: 500 };
const failed = { error: 'HTTP 500' };
const record = (history, { snap = today, t212 = null, ibkr = null, exchanges = [] } = {}) =>
  recordDay(history, snap, { brokers: [t212, ibkr], exchanges });

test('recordDay: a failed Trading 212 with no reading adds nothing', () => {
  const history = [yesterday];
  assert.equal(record(history, { t212: failed, ibkr: read }), false);
  assert.deepEqual(history, [yesterday]);
});

test('recordDay: a failed IBKR with no reading adds nothing', () => {
  const history = [yesterday];
  assert.equal(record(history, { t212: read, ibkr: failed }), false);
  assert.deepEqual(history, [yesterday]);
});

test('recordDay: a failure later in the day keeps the good entry', () => {
  const history = [yesterday];
  assert.equal(record(history, { t212: read }), true);
  assert.equal(record(history, { snap: { ...today, net: 500 }, t212: failed }), false);
  assert.deepEqual(history, [yesterday, today]);
});

test('recordDay: a stale reading is recorded', () => {
  const history = [yesterday];
  assert.equal(record(history, { t212: { ...read, error: 'HTTP 500', stale: true } }), true);
  assert.deepEqual(history, [yesterday, today]);
});

test('recordDay: brokers that are not connected do not block', () => {
  const history = [];
  assert.equal(record(history, { t212: null, ibkr: undefined }), true);
  assert.deepEqual(history, [today]);
});

test('recordDay: a total with no exchange rate adds nothing', () => {
  const history = [yesterday];
  assert.equal(record(history, { t212: { totalEUR: null } }), false);
  assert.equal(record(history, { ibkr: { totalEUR: null, error: 'HTTP 500', stale: true } }), false);
  assert.deepEqual(history, [yesterday]);
});

test('recordDay: an unread exchange adds nothing', () => {
  const history = [yesterday];
  assert.equal(record(history, { exchanges: [{ items: [], totalEUR: 0 }, failed] }), false);
  assert.deepEqual(history, [yesterday]);
});

test('recordDay: replaces the same day and pushes a new one', () => {
  const history = [yesterday];
  const later = { ...today, net: 1100 };
  assert.equal(record(history, { t212: read, exchanges: [{ items: [], totalEUR: 0 }] }), true);
  assert.deepEqual(history, [yesterday, today]);
  assert.equal(record(history, { snap: later, t212: read }), true);
  assert.deepEqual(history, [yesterday, later]);
});
