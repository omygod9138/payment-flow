// Tests for the browser-only GitHub Pages demo (static/ecpay-demo.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCallback, buildCheckout, checkMacValue, isValidMac, simulatedCallback } from '../static/ecpay-demo.js';

const example = {
  TradeDesc: '促銷方案', PaymentType: 'aio', MerchantTradeDate: '2023/03/12 15:30:23',
  MerchantTradeNo: 'ecpay20230312153023', MerchantID: '3002607', ReturnURL: 'https://www.ecpay.com.tw/receive.php',
  ItemName: 'Apple iphone 15', TotalAmount: '30000', ChoosePayment: 'ALL', EncryptType: '1',
};
const plan = { id: 'daily-demo', name: 'Daily demo plan', amount: 30, periodType: 'D', frequency: 1, execTimes: 5 };
const newSub = () => ({ tradeNo: 'SUBTEST1', planId: plan.id, email: 'a@b.co', amount: 30, periodType: 'D', frequency: 1,
  execTimes: 5, status: 'pending', createdAt: new Date().toISOString(), totalSuccessTimes: 0, consecutiveFailures: 0 });

test('browser signature matches the ECPay published example', async () => {
  assert.equal(await checkMacValue(example), '6C51C9E6888DE861FD62FB1DD17029FC742634498FD813DC43D4243B5685B840');
});

test('checkout fields are signed and keep TotalAmount equal to PeriodAmount', async () => {
  const f = await buildCheckout(newSub(), plan, 'https://omygod9138.github.io/payment-flow/');
  assert.equal(f.TotalAmount, f.PeriodAmount);
  assert.equal(await isValidMac(f), true);
});

test('simulated callbacks follow the server rules', async () => {
  const db = { subscriptions: [newSub()], charges: [], callbackLog: [] };
  const sub = db.subscriptions[0];
  const first = await simulatedCallback(sub, 'first', true);
  assert.equal(await applyCallback(db, 'first', first), 'activated');
  assert.equal(await applyCallback(db, 'first', first), 'duplicate: already processed');
  assert.match(await applyCallback(db, 'first', { ...first, TradeAmt: '1' }), /invalid CheckMacValue/);
  for (let i = 0; i < 6; i++) await applyCallback(db, 'period', await simulatedCallback(sub, 'period', false));
  assert.equal(sub.status, 'stopped');
  assert.equal(db.charges.length, 7);
});
