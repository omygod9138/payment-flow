// The demo page. Plain HTML and JS, no build step. Its JS avoids backticks and "${"
// so this file can hold it in one template string.
export const DEMO_PAGE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ECPay recurring billing POC</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1d2330; --muted:#667085; --line:#e4e7ec; --brand:#1f6feb; --ok:#12805c; --warn:#b54708; --bad:#b42318; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; background:var(--bg); color:var(--ink); }
  header { background:#111827; color:#fff; padding:18px 28px; }
  header h1 { margin:0; font-size:20px; }
  header p { margin:4px 0 0; color:#cbd5e1; font-size:13px; }
  main { max-width:1180px; margin:0 auto; padding:24px 28px 60px; display:grid; gap:20px; }
  section { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:18px 20px; }
  h2 { margin:0 0 12px; font-size:16px; }
  .notice { border-left:4px solid var(--warn); background:#fffaeb; padding:10px 14px; border-radius:6px; font-size:14px; }
  .notice.ok { border-color:var(--ok); background:#ecfdf3; }
  .notice.bad { border-color:var(--bad); background:#fef3f2; }
  .plans { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:12px; }
  .plan { border:2px solid var(--line); border-radius:10px; padding:14px; cursor:pointer; }
  .plan:has(input:checked) { border-color:var(--brand); background:#f0f6ff; }
  .plan input { margin-right:6px; }
  .plan .price { font-size:22px; font-weight:700; margin:6px 0 2px; }
  .plan .meta { color:var(--muted); font-size:13px; }
  .row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-top:14px; }
  input[type=email] { padding:8px 10px; border:1px solid var(--line); border-radius:6px; min-width:260px; font:inherit; }
  button { font:inherit; font-size:13px; padding:6px 10px; border-radius:6px; border:1px solid var(--line); background:#fff; cursor:pointer; }
  button.primary { background:var(--brand); border-color:var(--brand); color:#fff; padding:8px 16px; font-size:15px; }
  button.danger { color:var(--bad); }
  button:disabled { opacity:.5; cursor:not-allowed; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:8px 6px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:600; }
  code, .mono { font-family:ui-monospace,Consolas,monospace; font-size:12px; }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; font-weight:600; background:#eef2f6; }
  .s-active, .s-completed { background:#dcfae6; color:var(--ok); }
  .s-pending { background:#eff4ff; color:#1849a9; }
  .s-past_due { background:#fef0c7; color:var(--warn); }
  .s-first_failed, .s-stopped, .s-cancelled { background:#fee4e2; color:var(--bad); }
  .actions { display:flex; gap:6px; flex-wrap:wrap; }
  .muted { color:var(--muted); }
  details pre { background:#0f172a; color:#e2e8f0; padding:10px; border-radius:6px; overflow:auto; max-height:260px; font-size:12px; }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:20px; }
  @media (max-width: 900px) { .grid2 { grid-template-columns:1fr; } }
  dl { display:grid; grid-template-columns:max-content 1fr; gap:4px 14px; margin:0; font-size:14px; }
  dt { color:var(--muted); }
</style>
</head>
<body>
<header>
  <h1>ECPay recurring billing POC</h1>
  <p>Plans: Shopify link → this page → choose a plan → pay on ECPay (全方位金流 信用卡定期定額).
    Subscribe to this order: Shopify cart checkbox → shipping details → pay on ECPay → a paid Shopify order after each charge. <a href="/shopify-demo" style="color:#93c5fd">Open the demo cart</a></p>
</header>
<main>
  <div id="banner"></div>

  <section>
    <h2>1. Choose a plan</h2>
    <div class="plans" id="plans"></div>
    <div class="row">
      <input type="email" id="email" placeholder="customer@example.com" value="demo@example.com">
      <button class="primary" id="subscribe">Subscribe and pay with ECPay</button>
    </div>
  </section>

  <div class="grid2">
    <section>
      <h2>2. Pay on ECPay's test page</h2>
      <dl>
        <dt>Card number</dt><dd class="mono">4311-9522-2222-2222</dd>
        <dt>Security code</dt><dd class="mono">222</dd>
        <dt>Expiry</dt><dd>Any future date</dd>
        <dt>OTP / SMS</dt><dd>Use the code that ECPay's test page shows</dd>
      </dl>
      <p class="muted" style="font-size:13px">After payment, ECPay sends your browser back here (OrderResultURL). That return only shows a message. Access turns on only after a verified server callback (ReturnURL) or a reconciliation query.</p>
    </section>
    <section>
      <h2>3. See the results</h2>
      <p style="margin-top:0;font-size:14px">Each subscription below shows its status, access, and every recorded charge. Use:</p>
      <ul style="font-size:14px;margin:0;padding-left:18px">
        <li><b>Query ECPay</b>: calls QueryCreditCardPeriodInfo and syncs status. It never charges.</li>
        <li><b>Simulate</b>: sends a correctly signed fake callback to this server (stage only).</li>
        <li><b>Cancel</b>: calls CreditCardPeriodAction with Action=Cancel. It is permanent.</li>
      </ul>
    </section>
  </div>

  <section>
    <h2>Subscriptions <button id="reconcileAll" style="float:right">Run daily reconciliation now</button></h2>
    <div id="subs" class="muted">Loading…</div>
  </section>

  <section>
    <h2>Callback log <span class="muted" style="font-weight:400;font-size:13px">(latest 30, newest first)</span></h2>
    <div id="log" class="muted">No callbacks yet.</div>
  </section>
</main>

<script>
var state = null;
var openRows = {};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function twd(n) { return 'TWD ' + Number(n).toLocaleString('en-US'); }
function period(p) {
  var unit = { D: 'day', M: 'month', Y: 'year' }[p.periodType];
  return 'every ' + (p.frequency > 1 ? p.frequency + ' ' + unit + 's' : unit) + ', ' + p.execTimes + ' charges max';
}
function api(method, url, body) {
  return fetch(url, {
    method: method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (data) {
      if (!r.ok) throw new Error(data.message || ('HTTP ' + r.status));
      return data;
    });
  });
}
function flash(html, kind) {
  document.getElementById('banner').innerHTML = '<div class="notice ' + (kind || '') + '">' + html + '</div>';
}

function renderPlans() {
  var el = document.getElementById('plans');
  if (el.childElementCount) return;
  el.innerHTML = state.plans.map(function (p, i) {
    return '<label class="plan"><div><input type="radio" name="plan" value="' + esc(p.id) + '"' + (i === 0 ? ' checked' : '') + '><b>' + esc(p.name) + '</b></div>' +
      '<div class="price">' + twd(p.amount) + '</div><div class="meta">' + esc(period(p)) + '</div>' +
      '<div class="meta" style="margin-top:6px">' + esc(p.description) + '</div></label>';
  }).join('');
}

function renderSubs() {
  var el = document.getElementById('subs');
  if (!state.subscriptions.length) { el.innerHTML = 'No subscriptions yet. Choose a plan above.'; return; }
  var dev = state.devTools;
  var rows = state.subscriptions.map(function (s) {
    var plan = s.kind === 'order'
      ? { name: 'Subscribe to this order (' + s.order.items.length + ' item(s))' }
      : state.plans.filter(function (p) { return p.id === s.planId; })[0] || {};
    var acts = [];
    if (s.status === 'pending') acts.push('<button data-act="pay" data-id="' + s.tradeNo + '" data-kind="' + (s.kind || 'plan') + '">Pay on ECPay</button>');
    if (s.kind === 'order') {
      acts.push('<a class="mono" href="/subscribe-order/' + s.tradeNo + '">customer page</a>');
      if (s.charges.some(function (c) { return c.success && !c.shopifyOrderId; })) acts.push('<button data-act="shopify-sync" data-id="' + s.tradeNo + '">Retry Shopify orders</button>');
    }
    acts.push('<button data-act="reconcile" data-id="' + s.tradeNo + '">Query ECPay</button>');
    if (['active', 'past_due'].indexOf(s.status) >= 0) acts.push('<button class="danger" data-act="cancel" data-id="' + s.tradeNo + '">Cancel</button>');
    if (dev) {
      acts.push('<button data-act="sim" data-kind="first" data-ok="1" data-id="' + s.tradeNo + '">Simulate first ✓</button>');
      acts.push('<button data-act="sim" data-kind="first" data-ok="0" data-id="' + s.tradeNo + '">Simulate first ✗</button>');
      acts.push('<button data-act="sim" data-kind="period" data-ok="1" data-id="' + s.tradeNo + '">Simulate period ✓</button>');
      acts.push('<button data-act="sim" data-kind="period" data-ok="0" data-id="' + s.tradeNo + '">Simulate period ✗</button>');
    }
    var charges = s.charges.length
      ? '<table><tr><th>Source</th><th>Result</th><th>Amount</th><th>gwsr</th><th>Process date</th><th>Simulated</th><th>Received</th><th>Shopify order</th></tr>' +
        s.charges.map(function (c) {
          return '<tr><td>' + esc(c.source) + '</td><td>' + (c.success ? '✅ ' : '❌ ') + esc(c.rtnCode) + ' ' + esc(c.rtnMsg) + '</td><td>' + twd(c.amount) +
            '</td><td class="mono">' + esc(c.gwsr || '') + '</td><td>' + esc(c.processDate || '') + '</td><td>' + (c.simulated ? 'yes' : 'no') +
            '</td><td>' + esc(new Date(c.receivedAt).toLocaleString()) + '</td><td>' +
            (c.shopifyOrderName ? esc(c.shopifyOrderName) : c.shopifyError ? '❌ ' + esc(c.shopifyError) : (c.success && s.kind === 'order' ? 'pending' : '')) + '</td></tr>';
        }).join('') + '</table>'
      : '<span class="muted">No charges recorded.</span>';
    return '<tr><td class="mono">' + esc(s.tradeNo) + '<br><span class="muted">' + esc(s.email) + '</span></td>' +
      '<td>' + esc(plan.name || s.planId) + '<br><span class="muted">' + twd(s.amount) + '</span></td>' +
      '<td><span class="badge s-' + esc(s.status) + '">' + esc(s.status) + '</span>' + (s.lastRtnMsg ? '<br><span class="muted">' + esc(s.lastRtnMsg) + '</span>' : '') + '</td>' +
      '<td>' + (s.hasAccess ? '🟢 on' : '⚪ off') + '</td>' +
      '<td>' + s.totalSuccessTimes + ' / ' + s.execTimes + (s.consecutiveFailures ? '<br><span style="color:var(--bad)">' + s.consecutiveFailures + ' failed in a row</span>' : '') + '</td>' +
      '<td>' + (s.card4no ? '•••• ' + esc(s.card4no) : '') + '</td>' +
      '<td><div class="actions">' + acts.join('') + '</div>' +
      '<details data-id="' + s.tradeNo + '"' + (openRows[s.tradeNo] ? ' open' : '') + '><summary>' + s.charges.length + ' charge(s)</summary>' + charges + '</details></td></tr>';
  });
  el.innerHTML = '<table><tr><th>Trade no.</th><th>Plan</th><th>Status</th><th>Access</th><th>Charges</th><th>Card</th><th>Actions</th></tr>' + rows.join('') + '</table>';
}

function renderLog() {
  var el = document.getElementById('log');
  if (!state.callbackLog.length) { el.innerHTML = 'No callbacks yet.'; return; }
  el.innerHTML = '<table><tr><th>Time</th><th>Route</th><th>Trade no.</th><th>Outcome</th><th>Body</th></tr>' +
    state.callbackLog.map(function (e) {
      return '<tr><td>' + esc(new Date(e.at).toLocaleTimeString()) + '</td><td>' + esc(e.route) + '</td><td class="mono">' + esc(e.body.MerchantTradeNo) +
        '</td><td>' + esc(e.outcome) + '</td><td><details><summary>show</summary><pre>' + esc(JSON.stringify(e.body, null, 2)) + '</pre></details></td></tr>';
    }).join('') + '</table>';
}

function renderBanner() {
  var q = new URLSearchParams(location.search);
  if (q.get('result')) {
    var ok = q.get('result') === '1';
    flash((ok ? 'ECPay says the payment succeeded' : 'ECPay returned RtnCode ' + esc(q.get('result'))) + ' for <code>' + esc(q.get('tradeNo')) + '</code>. ' +
      esc(q.get('msg') || '') + (ok && !state.callbacksReachable ? ' ECPay cannot reach this server, so press <b>Query ECPay</b> to activate it.' : ''), ok ? 'ok' : 'bad');
    history.replaceState(null, '', '/');
    return;
  }
  if (document.getElementById('banner').innerHTML) return;
  if (!state.callbacksReachable) {
    flash('<b>APP_URL is ' + esc(state.appUrl) + '.</b> ECPay cannot reach callbacks on localhost. Start a tunnel (for example <code>cloudflared tunnel --url http://localhost:3000</code>), set APP_URL to the https URL, and restart. Without it, use <b>Query ECPay</b> or <b>Simulate</b>.');
  } else {
    flash('Environment: <b>' + esc(state.env) + '</b> · MerchantID ' + esc(state.merchantId) + ' · callbacks go to <code>' + esc(state.appUrl) + '/ecpay/first</code> and <code>/ecpay/period</code>', 'ok');
  }
}

function load() {
  return api('GET', '/api/state').then(function (s) {
    state = s;
    renderPlans(); renderSubs(); renderLog(); renderBanner();
  }).catch(function (e) { flash('Could not load state: ' + esc(e.message), 'bad'); });
}

document.getElementById('subscribe').addEventListener('click', function () {
  var plan = document.querySelector('input[name=plan]:checked');
  api('POST', '/api/subscriptions', { planId: plan && plan.value, email: document.getElementById('email').value })
    .then(function (r) { location.href = r.checkoutUrl; })
    .catch(function (e) { flash(esc(e.message), 'bad'); });
});

document.getElementById('reconcileAll').addEventListener('click', function (ev) {
  ev.target.disabled = true;
  api('POST', '/api/reconcile').then(function (r) {
    flash('Reconciled ' + r.length + ' subscription(s): ' + esc(r.map(function (x) { return x.tradeNo + ' ' + (x.ok ? x.status + ' (+' + x.added + ')' : 'error: ' + x.error); }).join('; ') || 'nothing to check'), 'ok');
  }).catch(function (e) { flash(esc(e.message), 'bad'); }).then(function () { ev.target.disabled = false; load(); });
});

document.getElementById('subs').addEventListener('toggle', function (ev) {
  if (ev.target.tagName === 'DETAILS') openRows[ev.target.getAttribute('data-id')] = ev.target.open;
}, true);

document.getElementById('subs').addEventListener('click', function (ev) {
  var b = ev.target.closest('button');
  if (!b) return;
  var id = b.getAttribute('data-id');
  var act = b.getAttribute('data-act');
  if (act === 'pay') { location.href = (b.getAttribute('data-kind') === 'order' ? '/subscribe-order/' : '/checkout/') + id; return; }
  if (act === 'cancel' && !confirm('Cancel ' + id + ' at ECPay? This is permanent.')) return;
  b.disabled = true;
  var p;
  if (act === 'reconcile') p = api('POST', '/api/subscriptions/' + id + '/reconcile').then(function (r) {
    flash('Query result for <code>' + esc(id) + '</code>: ' + esc(r.note || ('status ' + r.sub.status + ', ' + r.added + ' new charge(s)')) +
      '<details><summary>ECPay response</summary><pre>' + esc(JSON.stringify(r.info.raw, null, 2)) + '</pre></details>', r.info.rtnCode === '1' ? 'ok' : '');
  });
  if (act === 'cancel') p = api('POST', '/api/subscriptions/' + id + '/cancel').then(function (r) {
    flash('Cancelled <code>' + esc(id) + '</code>: ' + esc(r.rtnCode + ' ' + r.rtnMsg), 'ok');
  });
  if (act === 'shopify-sync') p = api('POST', '/api/subscriptions/' + id + '/shopify-sync').then(function (r) {
    flash('Shopify orders: ' + esc(r.map(function (x) { return x.order || ('error: ' + x.error); }).join(', ') || 'nothing to create'), 'ok');
  });
  if (act === 'sim') p = api('POST', '/api/dev/simulate', { tradeNo: id, kind: b.getAttribute('data-kind'), success: b.getAttribute('data-ok') === '1' }).then(function (r) {
    flash('Simulated ' + esc(b.getAttribute('data-kind')) + ' callback → HTTP ' + r.httpStatus + ' <code>' + esc(r.response) + '</code>', 'ok');
  });
  p.catch(function (e) { flash(esc(e.message), 'bad'); }).then(function () { load(); });
});

load();
setInterval(load, 5000);
</script>
</body>
</html>`;
