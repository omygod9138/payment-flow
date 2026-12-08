import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module.js';
import { BillingService } from '../src/billing/billing.service.js';
import { Store } from '../src/billing/store.js';
import { filePersistence } from '../src/billing/store-file.js';
import { loadConfig } from '../src/config.js';
import { checkMacValue } from '../src/ecpay/check-mac-value.js';
import { EcpayClient, parseEcpayResponse } from '../src/ecpay/ecpay.client.js';

const KEY = 'pwFHCqoQZGmho4w6';
const IV = 'EkRm7iFT261dpevs';
let app: INestApplication;
let base = '';

function signed(p: Record<string, string>) {
  return { ...p, CheckMacValue: checkMacValue(p, KEY, IV) };
}
async function form(path: string, body: Record<string, string>) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  return { status: res.status, text: await res.text(), type: res.headers.get('content-type') ?? '' };
}
async function json(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json()) as any };
}
async function newSub(planId = 'daily-demo') {
  const r = await json('POST', '/api/subscriptions', { planId, email: 'demo@example.com' });
  assert.equal(r.status, 201);
  return r.data.tradeNo as string;
}
async function sub(tradeNo: string) {
  const r = await json('GET', '/api/state');
  return r.data.subscriptions.find((s: any) => s.tradeNo === tradeNo);
}
function firstBody(tradeNo: string, rtn = '1', amount = '30') {
  return signed({
    MerchantID: '3002607', MerchantTradeNo: tradeNo, StoreID: '', RtnCode: rtn, RtnMsg: rtn === '1' ? '交易成功' : 'fail',
    TradeNo: '2412080000001', TradeAmt: amount, PaymentDate: '2026/12/08 17:00:00', PaymentType: 'Credit_CreditCard',
    PaymentTypeChargeFee: '0', TradeDate: '2026/12/08 16:59:00', SimulatePaid: '0', gwsr: '1000', card4no: '2222',
    CustomField1: '', CustomField2: '', CustomField3: '', CustomField4: '',
  });
}
function periodBody(tradeNo: string, n: number, rtn = '1') {
  return signed({
    MerchantID: '3002607', MerchantTradeNo: tradeNo, StoreID: '', RtnCode: rtn, RtnMsg: rtn === '1' ? '成功' : '失敗',
    PeriodType: 'D', Frequency: '1', ExecTimes: '5', Amount: '30', gwsr: rtn === '1' ? String(2000 + n) : '',
    ProcessDate: `2026/12/${String(8 + n).padStart(2, '0')} 10:00:00`, AuthCode: '777777', FirstAuthAmount: '30',
    TotalSuccessTimes: String(n), CustomField1: '', CustomField2: '', CustomField3: '', CustomField4: '',
  });
}

before(async () => {
  process.env.DATA_FILE = join(mkdtempSync(join(tmpdir(), 'ecpay-poc-')), 'db.json');
  process.env.APP_URL = 'https://demo.example.com';
  process.env.RECONCILE_INTERVAL_MS = '0';
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
});
after(async () => {
  await app?.close();
});

test('checkout page posts a correctly signed recurring order to the stage server', async () => {
  const tradeNo = await newSub();
  const res = await fetch(`${base}/checkout/${tradeNo}`);
  const html = await res.text();
  assert.match(html, /action="https:\/\/payment-stage\.ecpay\.com\.tw\/Cashier\/AioCheckOut\/V5"/);
  const fields = Object.fromEntries([...html.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  assert.equal(fields.TotalAmount, fields.PeriodAmount);
  assert.equal(fields.ReturnURL, 'https://demo.example.com/ecpay/first');
  assert.equal(fields.PeriodReturnURL, 'https://demo.example.com/ecpay/period');
  assert.ok(tradeNo.length <= 20 && /^[A-Za-z0-9]+$/.test(tradeNo));
  assert.equal(checkMacValue(fields, KEY, IV), fields.CheckMacValue);
});

test('first callback activates once, replies 200 "1|OK", and is idempotent', async () => {
  const tradeNo = await newSub();
  const body = firstBody(tradeNo);
  const r1 = await form('/ecpay/first', body);
  assert.equal(r1.status, 200);
  assert.equal(r1.text, '1|OK');
  assert.match(r1.type, /text\/plain/);
  const r2 = await form('/ecpay/first', body);
  assert.equal(r2.text, '1|OK');
  const s = await sub(tradeNo);
  assert.equal(s.status, 'active');
  assert.equal(s.hasAccess, true);
  assert.equal(s.charges.length, 1);
});

test('rejects a callback with a bad CheckMacValue', async () => {
  const tradeNo = await newSub();
  const r = await form('/ecpay/first', { ...firstBody(tradeNo), TradeAmt: '1' });
  assert.equal(r.status, 400);
  assert.equal((await sub(tradeNo)).status, 'pending');
});

test('failed first charge does not grant access', async () => {
  const tradeNo = await newSub();
  await form('/ecpay/first', firstBody(tradeNo, '10100248'));
  const s = await sub(tradeNo);
  assert.equal(s.status, 'first_failed');
  assert.equal(s.hasAccess, false);
});

test('amount mismatch does not activate', async () => {
  const tradeNo = await newSub();
  await form('/ecpay/first', firstBody(tradeNo, '1', '1'));
  assert.equal((await sub(tradeNo)).status, 'pending');
});

test('period callbacks count charges and complete the schedule', async () => {
  const tradeNo = await newSub();
  await form('/ecpay/first', firstBody(tradeNo));
  for (let n = 2; n <= 5; n++) {
    const body = periodBody(tradeNo, n);
    assert.equal((await form('/ecpay/period', body)).text, '1|OK');
    await form('/ecpay/period', body); // duplicate delivery
  }
  const s = await sub(tradeNo);
  assert.equal(s.totalSuccessTimes, 5);
  assert.equal(s.status, 'completed');
  assert.equal(s.charges.length, 5);
});

test('failed period charges set past_due, then stopped after six', async () => {
  const tradeNo = await newSub();
  await form('/ecpay/first', firstBody(tradeNo));
  await form('/ecpay/period', periodBody(tradeNo, 1, '10100248'));
  let s = await sub(tradeNo);
  assert.equal(s.status, 'past_due');
  assert.equal(s.hasAccess, false);
  await form('/ecpay/period', periodBody(tradeNo, 2));
  assert.equal((await sub(tradeNo)).status, 'active');
  for (let n = 3; n <= 8; n++) await form('/ecpay/period', periodBody(tradeNo, n, '10100248'));
  s = await sub(tradeNo);
  assert.equal(s.status, 'stopped');
  assert.equal(s.consecutiveFailures, 6);
});

test('dev simulate sends a signed callback through the real endpoint', async () => {
  const tradeNo = await newSub();
  const r = await json('POST', '/api/dev/simulate', { tradeNo, kind: 'first', success: true });
  assert.equal(r.data.response, '1|OK');
  assert.equal((await sub(tradeNo)).status, 'active');
});

test('reconcile activates a pending order and adds missed charges without duplicates', async () => {
  const tradeNo = await newSub();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).includes('QueryCreditCardPeriodInfo')) {
      return new Response(JSON.stringify({
        MerchantID: '3002607', MerchantTradeNo: tradeNo, TradeNo: '2412080000009', RtnCode: 1,
        PeriodType: 'D', Frequency: 1, ExecTimes: 5, PeriodAmount: 30, amount: 30, gwsr: 1000,
        card4no: '2222', card6no: '431195', TotalSuccessTimes: 2, TotalSuccessAmount: 60, ExecStatus: '1',
        ExecLog: [
          { RtnCode: 1, amount: 30, gwsr: 1000, process_date: '2026/12/08 17:00:00', auth_code: '777777', TradeNo: '2412080000009' },
          { RtnCode: 1, amount: 30, gwsr: 1001, process_date: '2026/12/09 17:00:00', auth_code: '777777', TradeNo: '2412090000001' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  try {
    const r1 = await json('POST', `/api/subscriptions/${tradeNo}/reconcile`);
    assert.equal(r1.status, 200);
    assert.equal(r1.data.sub.status, 'active');
    assert.equal(r1.data.added, 2);
    const r2 = await json('POST', `/api/subscriptions/${tradeNo}/reconcile`);
    assert.equal(r2.data.added, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('cancel marks the subscription cancelled and later charges never restore access', async () => {
  const tradeNo = await newSub();
  await form('/ecpay/first', firstBody(tradeNo));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).includes('CreditCardPeriodAction')) {
      const p = signedResponse({ RtnCode: '1', RtnMsg: 'Success', MerchantID: '3002607', MerchantTradeNo: tradeNo });
      return new Response(new URLSearchParams(p).toString(), { status: 200 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  try {
    const r = await json('POST', `/api/subscriptions/${tradeNo}/cancel`);
    assert.equal(r.status, 200);
    assert.equal(r.data.sub.status, 'cancelled');
  } finally {
    globalThis.fetch = realFetch;
  }
  await form('/ecpay/period', periodBody(tradeNo, 2));
  const s = await sub(tradeNo);
  assert.equal(s.status, 'cancelled');
  assert.equal(s.hasAccess, false);
});

function signedResponse(p: Record<string, string>) {
  return { ...p, CheckMacValue: checkMacValue(p, KEY, IV) };
}

test('production rejects SimulatePaid=1', () => {
  const config = loadConfig({ ECPAY_ENV: 'production', ECPAY_MERCHANT_ID: '3002607', ECPAY_HASH_KEY: KEY, ECPAY_HASH_IV: IV, DATA_FILE: join(mkdtempSync(join(tmpdir(), 'ecpay-prod-')), 'db.json') });
  assert.equal(config.devTools, false);
  const store = new Store(filePersistence(config.dataFile));
  const billing = new BillingService(config, store, new EcpayClient(config));
  const s = billing.createSubscription('monthly', 'a@b.co');
  const outcome = billing.handleFirstResult({ ...firstBody(s.tradeNo, '1', '299'), SimulatePaid: '1' });
  assert.match(outcome, /ignored/);
  assert.equal(store.getSubscription(s.tradeNo)!.status, 'pending');
});

test('production needs real credentials', () => {
  assert.throws(() => loadConfig({ ECPAY_ENV: 'production' }), /ECPAY_MERCHANT_ID/);
});

test('parses both JSON and query-string ECPay responses', () => {
  assert.deepEqual(parseEcpayResponse('RtnCode=1&RtnMsg=OK'), { RtnCode: '1', RtnMsg: 'OK' });
  assert.deepEqual(parseEcpayResponse('{"RtnCode":1}'), { RtnCode: 1 });
});

test('reconcile keeps an unpaid order pending (real stage response for an unpaid order)', async () => {
  const tradeNo = await newSub();
  const realFetch = globalThis.fetch;
  // Captured from payment-stage.ecpay.com.tw on 2026-12-08: JSON body, text/html content type.
  const body = '{"ExecStatus":null,"MerchantID":"0","MerchantTradeNo":null,"TradeNo":null,"RtnCode":10200047,"PeriodType":null,"Frequency":0,"ExecTimes":0,"PeriodAmount":0,"amount":0,"gwsr":0,"process_date":null,"auth_code":null,"card4no":null,"card6no":null,"TotalSuccessTimes":0,"TotalSuccessAmount":0,"ExecLog":null}';
  globalThis.fetch = (async (url: any, init?: any) =>
    String(url).includes('QueryCreditCardPeriodInfo')
      ? new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      : realFetch(url, init)) as typeof fetch;
  try {
    const r = await json('POST', `/api/subscriptions/${tradeNo}/reconcile`);
    assert.equal(r.status, 200);
    assert.equal(r.data.sub.status, 'pending');
    assert.equal(r.data.info.rtnCode, '10200047');
  } finally {
    globalThis.fetch = realFetch;
  }
});
