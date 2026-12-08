import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Charge, Subscription } from '../billing/store.js';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const twd = (n: number) => `TWD ${n.toLocaleString('en-US')}`;
const PERIOD: Record<string, string> = { M: 'every month', D: 'every day (stage test)', Y: 'every year' };

const STYLE = `<style>
  body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f7f9;color:#1d2330}
  main{max-width:720px;margin:0 auto;padding:28px 20px 60px}
  section{background:#fff;border:1px solid #e4e7ec;border-radius:10px;padding:18px 20px;margin-bottom:18px}
  h1{font-size:22px;margin:0 0 16px} h2{font-size:16px;margin:0 0 12px}
  table{width:100%;border-collapse:collapse;font-size:14px} th,td{text-align:left;padding:7px 6px;border-bottom:1px solid #e4e7ec}
  td.n,th.n{text-align:right} tfoot td{font-weight:700;border:0}
  label{display:block;font-size:13px;color:#667085;margin-top:10px}
  input{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #d0d5dd;border-radius:6px;font:inherit;color:#1d2330}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}
  button,.btn{display:inline-block;margin-top:16px;background:#1f6feb;color:#fff;border:0;border-radius:6px;padding:10px 18px;font:inherit;cursor:pointer;text-decoration:none}
  .note{border-left:4px solid #b54708;background:#fffaeb;padding:10px 14px;border-radius:6px;font-size:14px}
  .ok{border-color:#12805c;background:#ecfdf3} .bad{border-color:#b42318;background:#fef3f2}
  .muted{color:#667085;font-size:13px} code{font-size:12px}
</style>`;

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>${STYLE}</head><body><main>${body}</main></body></html>`;
}

function orderTable(sub: Subscription): string {
  const o = sub.order!;
  const rows = o.items
    .map((i) => `<tr><td>${esc(i.title)}</td><td class="n">${i.quantity}</td><td class="n">${twd(i.unitPrice)}</td><td class="n">${twd(i.unitPrice * i.quantity)}</td></tr>`)
    .join('');
  const ship = o.shippingFee > 0 ? `<tr><td colspan="3">Shipping</td><td class="n">${twd(o.shippingFee)}</td></tr>` : '';
  return `<table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Total</th></tr></thead>
    <tbody>${rows}${ship}</tbody>
    <tfoot><tr><td colspan="3">Charged ${esc(PERIOD[sub.periodType] ?? sub.periodType)}</td><td class="n">${twd(sub.amount)}</td></tr></tfoot></table>
    <p class="muted">Each charge is the same amount. Later price changes in the store do not change it.${o.pricesVerified ? '' : ' <strong>Demo mode:</strong> prices came from the browser cart, not from the Shopify Admin API.'}</p>`;
}

/** Step 2: shipping details, then the signed ECPay form. */
export function detailsPage(sub: Subscription, error?: string, values: Record<string, string> = {}): string {
  const v = (k: string, fallback = '') => esc(values[k] ?? (sub.order?.shipping as unknown as Record<string, string> | undefined)?.[k] ?? fallback);
  return page(
    'Subscribe to this order',
    `<h1>Subscribe to this order</h1>
    <section><h2>Your order</h2>${orderTable(sub)}</section>
    <section><h2>Shipping details</h2>
      ${error ? `<p class="note bad">${esc(error)}</p>` : ''}
      <form method="post" action="/subscribe-order/${esc(sub.tradeNo)}">
        <label>Email<input name="email" type="email" required value="${v('email')}"></label>
        <div class="grid">
          <label>Last name<input name="lastName" required value="${v('lastName')}"></label>
          <label>First name<input name="firstName" value="${v('firstName')}"></label>
        </div>
        <label>Phone<input name="phone" required value="${v('phone')}"></label>
        <label>Address<input name="address1" required value="${v('address1')}"></label>
        <div class="grid">
          <label>City<input name="city" required value="${v('city')}"></label>
          <label>Postal code<input name="zip" value="${v('zip')}"></label>
        </div>
        <input type="hidden" name="countryCode" value="${v('countryCode', 'TW')}">
        <button type="submit">Continue to ECPay</button>
        <p class="muted">You pay the first charge now on ECPay's page. ECPay stores your card and charges it ${esc(PERIOD[sub.periodType] ?? '')}. We ship this order after each successful charge.</p>
      </form>
    </section>`,
  );
}

function chargeRow(c: Charge, n: number): string {
  const order = c.shopifyOrderName
    ? esc(c.shopifyOrderName)
    : c.success
      ? `<span title="${esc(c.shopifyError)}">${c.shopifyError ? 'failed, will retry' : 'pending'}</span>`
      : '-';
  return `<tr><td>${n}</td><td>${esc(c.processDate ?? c.receivedAt)}</td><td>${c.success ? 'Paid' : `Failed (${esc(c.rtnCode)})`}</td><td class="n">${twd(c.amount)}</td><td>${order}</td></tr>`;
}

/** After ECPay: the subscription status and the Shopify order for each charge. */
export function statusPage(sub: Subscription, charges: Charge[], query: Record<string, string> = {}): string {
  const banner =
    query.result === '1'
      ? '<p class="note ok">Payment received. Your subscription starts now.</p>'
      : query.result
        ? `<p class="note bad">ECPay did not accept the payment: ${esc(query.msg || query.result)}</p>`
        : '';
  const pay =
    sub.status === 'pending' && sub.order?.shipping
      ? `<a class="btn" href="/checkout/${esc(sub.tradeNo)}">Pay on ECPay</a>`
      : '';
  const rows = charges.map((c, i) => chargeRow(c, i + 1)).join('') || '<tr><td colspan="5" class="muted">No charges yet. ECPay calls our server after each charge.</td></tr>';
  return page(
    'Your order subscription',
    `<h1>Your order subscription</h1>${banner}
    <section><h2>Status: ${esc(sub.status)}</h2>
      <p class="muted">Subscription <code>${esc(sub.tradeNo)}</code>${sub.card4no ? `, card ending ${esc(sub.card4no)}` : ''}.</p>
      ${orderTable(sub)}${pay}</section>
    <section><h2>Charges and Shopify orders</h2>
      <table><thead><tr><th>#</th><th>Date</th><th>Result</th><th class="n">Amount</th><th>Shopify order</th></tr></thead><tbody>${rows}</tbody></table>
    </section>`,
  );
}

let snippetCache: string | undefined;
/** The theme snippet's HTML and script, with the Liquid parts filled in. */
export function renderedSnippet(appUrl: string): string {
  snippetCache ??= readFileSync(join(process.cwd(), 'shopify/theme/snippets/subscribe-this-order.liquid'), 'utf8');
  return snippetCache
    .replace(/\{%\s*comment\s*%\}[\s\S]*?\{%\s*endcomment\s*%\}/g, '')
    .replace(/\{\{\s*app_url\s*\|\s*json\s*\}\}/g, JSON.stringify(appUrl).replace(/</g, '\\u003c'));
}

export interface DemoProduct {
  variantId: number;
  title: string;
  price: number; // subunit, like /cart.js
}

export const DEMO_PRODUCTS: DemoProduct[] = [
  { variantId: 40000000001, title: 'Drip coffee bags (10 pack)', price: 35000 },
  { variantId: 40000000002, title: 'Oolong tea leaves 150 g', price: 42000 },
  { variantId: 40000000003, title: 'Pineapple cake (6 pieces)', price: 28000 },
];

/**
 * A stand-in for a Shopify cart page, for tests without a store. It serves a fake
 * /demo-cart.js and loads the real theme snippet, so the checkbox code path is the same.
 */
export function demoCartPage(appUrl: string): string {
  const data = JSON.stringify({
    currency: 'TWD',
    items: DEMO_PRODUCTS.map((p, i) => ({ variant_id: p.variantId, quantity: i === 0 ? 2 : 1, price: p.price, title: p.title })),
  });
  return page(
    'Demo Shopify cart',
    `<h1>Demo Shopify cart</h1>
    <p class="note">Stage demo. This page stands in for the Shopify cart and runs the real theme snippet. Check the box, then press Check out.</p>
    <section>
      <form action="/cart" method="post" id="cart">
        <table id="lines"></table>
        <div style="margin-top:16px">${renderedSnippet(appUrl)}</div>
        <button type="submit" name="checkout">Check out</button>
      </form>
    </section>
    <script>
      window.Shopify = { shop: 'demo-store.myshopify.com', routes: { root: '/demo-' } };
      var cart = ${data.replace(/</g, '\\u003c')};
      var realFetch = window.fetch;
      window.fetch = function (url, init) {
        if (String(url) === '/demo-cart.js') return Promise.resolve(new Response(JSON.stringify(cart), { headers: { 'Content-Type': 'application/json' } }));
        return realFetch(url, init);
      };
      document.getElementById('lines').innerHTML = '<tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th></tr>' + cart.items.map(function (i) {
        return '<tr><td>' + i.title + '</td><td class="n">' + i.quantity + '</td><td class="n">TWD ' + (i.price / 100) + '</td></tr>';
      }).join('');
      // Without the box, a real store opens Shopify Checkout. Here we only show a message.
      document.getElementById('cart').addEventListener('submit', function (e) { e.preventDefault(); alert('Box not checked: Shopify Checkout would open here.'); });
    </script>`,
  );
}
