import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module.js';
import { checkMacValue } from '../src/ecpay/check-mac-value.js';
import { buildSnapshot, ecpayItemName, normalizeLines, wholeTwd } from '../src/shopify/order-snapshot.js';
import { renderedSnippet } from '../src/shopify/pages.js';

const KEY = 'pwFHCqoQZGmho4w6';
const IV = 'EkRm7iFT261dpevs';
const signed = (p: Record<string, string>) => ({ ...p, CheckMacValue: checkMacValue(p, KEY, IV) });

const ENV_KEYS = ['DATA_FILE', 'APP_URL', 'RECONCILE_INTERVAL_MS', 'SHOPIFY_SHOP', 'SHOPIFY_ADMIN_TOKEN', 'ORDER_SHIPPING_FEE', 'ORDER_PERIOD_TYPE'];

async function startApp(env: Record<string, string>) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, {
    DATA_FILE: join(mkdtempSync(join(tmpdir(), 'order-sub-')), 'db.json'),
    APP_URL: 'https://demo.example.com',
    RECONCILE_INTERVAL_MS: '0',
    ...env,
  });
  const app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0);
  const base = (await app.getUrl()).replace('[::1]', 'localhost');
  return { app, base };
}

function client(base: string) {
  return {
    async form(path: string, body: Record<string, string>) {
      const res = await fetch(base + path, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body),
      });
      return { status: res.status, location: res.headers.get('location') ?? '', text: await res.text() };
    },
    async get(path: string) {
      const res = await fetch(base + path);
      return { status: res.status, text: await res.text() };
    },
    async json(method: string, path: string) {
      const res = await fetch(base + path, { method });
      return { status: res.status, data: (await res.json()) as any };
    },
    async sub(tradeNo: string) {
      const res = await fetch(`${base}/api/state`);
      const data = (await res.json()) as any;
      return data.subscriptions.find((s: any) => s.tradeNo === tradeNo);
    },
  };
}

const CART_LINES = JSON.stringify([
  { variantId: 40000000001, quantity: 2, price: 35000, title: 'Drip coffee bags (10 pack)' },
  { variantId: 40000000002, quantity: 1, price: 42000, title: 'Oolong tea leaves 150 g' },
]);
const SHIPPING = {
  email: 'buyer@example.com',
  lastName: 'Lin',
  firstName: 'Mei',
  phone: '0912345678',
  address1: 'No. 1, Section 1, Zhongxiao E. Rd.',
  city: 'Taipei',
  zip: '100',
  countryCode: 'TW',
};

function firstBody(tradeNo: string, amount: string) {
  return signed({
    MerchantID: '3002607', MerchantTradeNo: tradeNo, StoreID: '', RtnCode: '1', RtnMsg: '交易成功',
    TradeNo: '2412080000001', TradeAmt: amount, PaymentDate: '2026/12/08 17:00:00', PaymentType: 'Credit_CreditCard',
    PaymentTypeChargeFee: '0', TradeDate: '2026/12/08 16:59:00', SimulatePaid: '0', gwsr: '1000', card4no: '2222',
    CustomField1: 'order', CustomField2: '', CustomField3: '', CustomField4: '',
  });
}
function periodBody(tradeNo: string, amount: string, n: number) {
  return signed({
    MerchantID: '3002607', MerchantTradeNo: tradeNo, StoreID: '', RtnCode: '1', RtnMsg: '成功',
    PeriodType: 'M', Frequency: '1', ExecTimes: '999', Amount: amount, gwsr: String(2000 + n),
    ProcessDate: `2027/0${n}/08 10:00:00`, AuthCode: '777777', FirstAuthAmount: amount,
    TotalSuccessTimes: String(n), CustomField1: 'order', CustomField2: '', CustomField3: '', CustomField4: '',
  });
}

/** Cart → shipping details → signed ECPay form. Returns the trade number and the form fields. */
async function subscribeAndCheckout(c: ReturnType<typeof client>, base: string) {
  const start = await c.form('/shopify/subscribe', { lines: CART_LINES, currency: 'TWD', shop: 'demo-store.myshopify.com' });
  assert.equal(start.status, 303, start.text);
  const tradeNo = start.location.replace('/subscribe-order/', '');
  assert.match(tradeNo, /^[A-Za-z0-9]{1,20}$/);

  const form = await c.get(`/subscribe-order/${tradeNo}`);
  assert.match(form.text, /Shipping details/);

  const bad = await c.form(`/subscribe-order/${tradeNo}`, { ...SHIPPING, email: 'nope' });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /valid email/);

  const ok = await c.form(`/subscribe-order/${tradeNo}`, SHIPPING);
  assert.equal(ok.status, 303);
  assert.equal(ok.location, `/checkout/${tradeNo}`);

  const html = (await c.get(`/checkout/${tradeNo}`)).text;
  const fields = Object.fromEntries([...html.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  assert.equal(checkMacValue(fields, KEY, IV), fields.CheckMacValue);
  void base;
  return { tradeNo, fields };
}

describe('order snapshot helpers', () => {
  test('merges duplicate variants and validates quantity', () => {
    const lines = normalizeLines([
      { variant_id: 1, quantity: 1 },
      { variantId: 'gid://shopify/ProductVariant/1', quantity: 2 },
    ]);
    assert.deepEqual(lines.map((l) => [l.variantId, l.quantity]), [['gid://shopify/ProductVariant/1', 3]]);
    assert.throws(() => normalizeLines([]), /empty/);
    assert.throws(() => normalizeLines([{ variantId: 1, quantity: 0 }]), /Quantity/);
    assert.throws(() => normalizeLines([{ variantId: 'x', quantity: 1 }]), /Invalid variant/);
  });

  test('ECPay takes whole TWD only', () => {
    assert.equal(wholeTwd('299.00'), 299);
    assert.throws(() => wholeTwd('299.50'), /whole TWD/);
  });

  test('total includes shipping and ItemName uses "#"', () => {
    const s = buildSnapshot(
      [{ variantId: 'a', quantity: 2 }, { variantId: 'b', quantity: 1 }],
      [{ variantId: 'a', title: 'Tea #1', unitPrice: 100 }, { variantId: 'b', title: 'Cake', unitPrice: 50 }],
      { shippingFee: 80, periodType: 'M', pricesVerified: true },
    );
    assert.equal(s.total, 330);
    assert.equal(ecpayItemName(s), 'Tea  1 x2#Cake x1#Shipping');
  });

  test('theme snippet intercepts only the checkout button and posts to our backend', () => {
    const out = renderedSnippet('https://pay.example.com');
    assert.match(out, /var APP_URL = "https:\/\/pay\.example\.com";/);
    assert.match(out, /submitter\.name === 'checkout'/);
    assert.match(out, /\/shopify\/subscribe/);
    assert.doesNotMatch(out, /\{%|\{\{/);
  });
});

describe('demo mode (no Shopify token)', () => {
  let app: INestApplication;
  after(async () => app?.close());

  test('cart → shipping → ECPay recurring form → one Shopify order per paid charge', async () => {
    const started = await startApp({ ORDER_SHIPPING_FEE: '60' });
    app = started.app;
    const c = client(started.base);

    assert.equal((await c.get('/shopify-demo')).status, 200);
    const { tradeNo, fields } = await subscribeAndCheckout(c, started.base);

    // 2 × 350 + 420 + 60 shipping
    assert.equal(fields.TotalAmount, '1180');
    assert.equal(fields.PeriodAmount, '1180');
    assert.equal(fields.PeriodType, 'M');
    assert.equal(fields.Frequency, '1');
    assert.equal(fields.ItemName, 'Drip coffee bags (10 pack) x2#Oolong tea leaves 150 g x1#Shipping');
    assert.equal(fields.ClientBackURL, `https://demo.example.com/subscribe-order/${tradeNo}`);

    const r1 = await c.form('/ecpay/first', firstBody(tradeNo, '1180'));
    assert.equal(r1.text, '1|OK');
    await c.form('/ecpay/first', firstBody(tradeNo, '1180')); // duplicate delivery
    const r2 = await c.form('/ecpay/period', periodBody(tradeNo, '1180', 2));
    assert.equal(r2.text, '1|OK');

    const s = await c.sub(tradeNo);
    assert.equal(s.kind, 'order');
    assert.equal(s.status, 'active');
    assert.equal(s.order.pricesVerified, false);
    assert.deepEqual(s.charges.map((ch: any) => ch.shopifyOrderName), ['#DEMO-1', '#DEMO-2']);

    const page = await c.get(`/subscribe-order/${tradeNo}?result=1`);
    assert.match(page.text, /Payment received/);
    assert.match(page.text, /#DEMO-2/);

    // The browser return from ECPay goes to the customer page, not the admin demo.
    const back = await c.form('/ecpay/result', firstBody(tradeNo, '1180'));
    assert.equal(back.status, 303);
    assert.match(back.location, new RegExp(`^/subscribe-order/${tradeNo}\\?`));
  });

  test('rejects a non-TWD cart and an unknown subscription', async () => {
    const c = client((await app.getUrl()).replace('[::1]', 'localhost'));
    assert.equal((await c.form('/shopify/subscribe', { lines: CART_LINES, currency: 'USD' })).status, 400);
    assert.equal((await c.form('/shopify/subscribe', { lines: 'not json' })).status, 400);
    assert.equal((await c.get('/subscribe-order/NOPE')).status, 404);
  });
});

describe('with the Shopify Admin API', () => {
  let app: INestApplication;
  const realFetch = globalThis.fetch;
  const calls: Array<{ query: string; variables: any }> = [];
  let failOrderCreate = true;
  let orderNo = 1000;

  after(async () => {
    globalThis.fetch = realFetch;
    await app?.close();
  });

  test('re-prices the cart, keeps 1|OK when Shopify fails, and retries the order', async () => {
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith('https://test-store.myshopify.com/admin/api/')) {
        assert.equal(init.headers['X-Shopify-Access-Token'], 'shpat_test');
        const { query, variables } = JSON.parse(init.body);
        calls.push({ query, variables });
        if (query.includes('nodes(ids')) {
          return Response.json({
            data: {
              shop: { currencyCode: 'TWD' },
              nodes: [
                { id: 'gid://shopify/ProductVariant/40000000001', title: 'Default Title', sku: 'DRIP10', price: '300.00', availableForSale: true, product: { title: 'Drip coffee bags', status: 'ACTIVE' } },
                { id: 'gid://shopify/ProductVariant/40000000002', title: '150 g', sku: 'OOL150', price: '400.00', availableForSale: true, product: { title: 'Oolong tea', status: 'ACTIVE' } },
              ],
            },
          });
        }
        if (query.includes('orderCreate')) {
          if (failOrderCreate) return Response.json({ errors: [{ message: 'Throttled' }] });
          orderNo += 1;
          return Response.json({ data: { orderCreate: { order: { id: `gid://shopify/Order/${orderNo}`, name: `#${orderNo}` }, userErrors: [] } } });
        }
      }
      return realFetch(url, init);
    }) as typeof fetch;

    const started = await startApp({ SHOPIFY_SHOP: 'test-store.myshopify.com', SHOPIFY_ADMIN_TOKEN: 'shpat_test' });
    app = started.app;
    const c = client(started.base);
    const { tradeNo, fields } = await subscribeAndCheckout(c, started.base);

    // Shopify prices win over the browser's (2 × 300 + 400), and there is no shipping fee by default.
    assert.equal(fields.TotalAmount, '1000');
    assert.equal(fields.ItemName, 'Drip coffee bags x2#Oolong tea - 150 g x1');

    const r1 = await c.form('/ecpay/first', firstBody(tradeNo, '1000'));
    assert.equal(r1.text, '1|OK', 'ECPay must get 1|OK even when Shopify fails');
    let s = await c.sub(tradeNo);
    assert.equal(s.status, 'active');
    assert.match(s.charges[0].shopifyError, /Throttled/);

    failOrderCreate = false;
    const retry = await c.json('POST', `/api/subscriptions/${tradeNo}/shopify-sync`);
    assert.deepEqual(retry.data.map((r: any) => r.order), ['#1001']);
    const again = await c.json('POST', `/api/subscriptions/${tradeNo}/shopify-sync`);
    assert.deepEqual(again.data, [], 'no second order for the same charge');

    const order = calls.filter((x) => x.query.includes('orderCreate')).at(-1)!.variables;
    assert.equal(order.order.financialStatus, 'PAID');
    assert.equal(order.order.email, 'buyer@example.com');
    assert.equal(order.order.shippingAddress.city, 'Taipei');
    assert.deepEqual(order.order.lineItems, [
      { variantId: 'gid://shopify/ProductVariant/40000000001', quantity: 2, priceSet: { shopMoney: { amount: '300', currencyCode: 'TWD' } } },
      { variantId: 'gid://shopify/ProductVariant/40000000002', quantity: 1, priceSet: { shopMoney: { amount: '400', currencyCode: 'TWD' } } },
    ]);
    assert.equal(order.order.transactions[0].gateway, 'ECPay recurring');
    assert.equal(order.order.transactions[0].amountSet.shopMoney.amount, '1000');
    assert.equal(order.order.test, true);
    assert.equal(order.options.inventoryBehaviour, 'DECREMENT_OBEYING_POLICY');

    await c.form('/ecpay/period', periodBody(tradeNo, '1000', 2));
    s = await c.sub(tradeNo);
    assert.deepEqual(s.charges.map((ch: any) => ch.shopifyOrderName), ['#1001', '#1002']);
  });
});
