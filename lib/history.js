'use strict';

const brokerUsable = (b) => b == null || ((!b.error || Boolean(b.stale)) && Number.isFinite(b.totalEUR));
const exchangeUsable = (x) => Boolean(x.items);

function recordDay(history, snap, { brokers, exchanges }) {
  if (!brokers.every(brokerUsable) || !exchanges.every(exchangeUsable)) return false;
  const last = history[history.length - 1];
  if (last && last.date === snap.date) history[history.length - 1] = snap;
  else history.push(snap);
  return true;
}

module.exports = { recordDay };
