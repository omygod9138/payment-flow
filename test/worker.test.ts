// Tests for the Cloudflare Worker router (src/worker/router.ts) with an in-memory store.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BillingService } from '../src/billing/billing.service.js';
import { memoryPersistence, Store } from '../src/billing/store.js';
import { loadConfig } from '../src/config.js';
import { checkMacValue } from '../src/ecpay/check-mac-value.js';
import { EcpayClient } from '../src/ecpay/ecpay.client.js';
import { handle } from '../src/worker/router.js';

const KEY = 'pwFHCqoQZGmho4w6';
const IV = 'EkRm7iFT261dpevs';
const ORIGIN = 'https://ecpay-poc.example.workers.dev';

function app() {
  const config = loadConfig({ APP_URL: ORIGIN, RECONCILE_INTERVAL_MS: '0' });
  const store = new Store(memoryPersistence());
  const ecpay = new EcpayClient(config);
  const deps = { config, store, ecpay, billing: new BillingService(config, store, ecpay, { warn: () => {} }) };
  const call = (method: string, path: string, body?: unknown, form = false) =>
    handle(
      new Request(ORIGIN + path, {
        method,
        headers: body ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {},
        body: body ? (form ? new URLSearchParams(body as Record<string, string>) : JSON.stringify(body)) : undefined,
      }),
      deps,
    );
  return { call, store };
}

const firstBody = (tradeNo: string) => {
  const p = {
    MerchantID: '3002607', MerchantTradeNo: tradeNo, StoreID: '', RtnCode: '1', RtnMsg: '交易成功',
    TradeNo: '2412080000001', TradeAmt: '30', PaymentDate: '2026/12/08 17:00:00', PaymentType: 'Credit_CreditCard',
    PaymentTypeChargeFee: '0', TradeDate: '2026/12/08 16:59:00', SimulatePaid: '0', gwsr: '1000', card4no: '2222',
    CustomField1: '', CustomField2: '', CustomField3: '', CustomField4: '',
  };
  return { ...p, CheckMacValue: checkMacValue(p, KEY, IV) };
};

test('worker: create, checkout form uses the Worker URL for callbacks', async () => {
  const { call } = app();
  const r = await call('POST', '/api/subscriptions', { planId: 'daily-demo', email: 'a@b.co' });
  assert.equal(r.status, 201);
  const { tradeNo } = (await r.json()) as { tradeNo: string };
  const page = await (await call('GET', `/checkout/${tradeNo}`)).text();
  const fields = Object.fromEntries([...page.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  assert.equal(fields.ReturnURL, `${ORIGIN}/ecpay/first`);
  assert.equal(fields.PeriodReturnURL, `${ORIGIN}/ecpay/period`);
  assert.equal(checkMacValue(fields, KEY, IV), fields.CheckMacValue);
});

test('worker: callback replies 200 "1|OK", is idempotent, and rejects a bad CheckMacValue', async () => {
  const { call } = app();
  const { tradeNo } = (await (await call('POST', '/api/subscriptions', { planId: 'daily-demo', email: 'a@b.co' })).json()) as any;
  const bad = await call('POST', '/ecpay/first', { ...firstBody(tradeNo), TradeAmt: '1' }, true);
  assert.equal(bad.status, 400);
  for (let i = 0; i < 2; i++) {
    const ok = await call('POST', '/ecpay/first', firstBody(tradeNo), true);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '1|OK');
    assert.match(ok.headers.get('content-type') ?? '', /text\/plain/);
  }
  const state = (await (await call('GET', '/api/state')).json()) as any;
  const sub = state.subscriptions.find((s: any) => s.tradeNo === tradeNo);
  assert.equal(sub.status, 'active');
  assert.equal(sub.charges.length, 1);
  assert.equal(state.callbacksReachable, true);
});

test('worker: simulate goes through the callback route; errors use the NestJS JSON shape', async () => {
  const { call } = app();
  const { tradeNo } = (await (await call('POST', '/api/subscriptions', { planId: 'monthly', email: 'a@b.co' })).json()) as any;
  const sim = (await (await call('POST', '/api/dev/simulate', { tradeNo, kind: 'first', success: true })).json()) as any;
  assert.equal(sim.response, '1|OK');
  const bad = await call('POST', '/api/subscriptions', { planId: 'nope', email: 'a@b.co' });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { statusCode: 400, message: 'Unknown plan' });
  assert.equal((await call('GET', '/nope')).status, 404);
});

test('worker: result redirect and demo page', async () => {
  const { call } = app();
  assert.match(await (await call('GET', '/')).text(), /<html/i);
  const r = await call('POST', '/ecpay/result', firstBody('SUBX'), true);
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location') ?? '', /^\/\?tradeNo=SUBX&result=1/);
});

test('worker: admin page and /api/admin group failed charges into retry runs', async () => {
  const { call } = app();
  assert.match(await (await call('GET', '/admin')).text(), /Billing admin/);
  const create = async () => ((await (await call('POST', '/api/subscriptions', { planId: 'daily-demo', email: 'r@b.co' })).json()) as any).tradeNo as string;
  const sim = (tradeNo: string, kind: string, success: boolean) => call('POST', '/api/dev/simulate', { tradeNo, kind, success });

  const recovered = await create();
  await sim(recovered, 'first', true);
  await sim(recovered, 'period', false);
  await sim(recovered, 'period', false);
  await sim(recovered, 'period', true);

  const stopped = await create();
  await sim(stopped, 'first', true);
  for (let i = 0; i < 6; i++) await sim(stopped, 'period', false);

  const retrying = await create();
  await sim(retrying, 'first', true);
  await sim(retrying, 'period', false);

  const firstFail = await create();
  await sim(firstFail, 'first', false);

  const view = (await (await call('GET', '/api/admin')).json()) as any;
  assert.equal(view.subscribers.length, 4);
  assert.equal(view.transactions.length, 4 + 7 + 2 + 1);
  assert.equal(view.summary.failedTransactions, 2 + 6 + 1 + 1);
  const run = (id: string) => view.retries.filter((r: any) => r.tradeNo === id);
  assert.deepEqual(run(recovered).map((r: any) => [r.outcome, r.failedAttempts, r.attempts.length]), [['recovered', 2, 3]]);
  assert.deepEqual(run(stopped).map((r: any) => [r.outcome, r.failedAttempts]), [['stopped', 6]]);
  assert.deepEqual(run(retrying).map((r: any) => [r.outcome, r.failedAttempts]), [['retrying', 1]]);
  assert.deepEqual(run(firstFail).map((r: any) => r.outcome), ['no_retry']);
  assert.equal(view.summary.openRetries, 1);
});
