// The admin page: subscribers, transaction log, and retries of failed charges.
// Plain HTML and JS, no build step. Its JS avoids backticks and "${" so this file can hold it in one template string.
export const ADMIN_PAGE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ECPay billing admin</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1d2330; --muted:#667085; --line:#e4e7ec; --brand:#1f6feb; --ok:#12805c; --warn:#b54708; --bad:#b42318; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; background:var(--bg); color:var(--ink); }
  header { background:#111827; color:#fff; padding:16px 28px; display:flex; align-items:center; gap:18px; flex-wrap:wrap; }
  header h1 { margin:0; font-size:20px; }
  header .env { color:#cbd5e1; font-size:13px; }
  header a { color:#93c5fd; font-size:13px; margin-left:auto; }
  main { max-width:1280px; margin:0 auto; padding:20px 28px 60px; display:grid; gap:18px; }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; }
  .tile { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
  .tile .label { color:var(--muted); font-size:12px; }
  .tile .value { font-size:22px; font-weight:700; font-variant-numeric:tabular-nums; }
  .tabs { display:flex; gap:4px; border-bottom:1px solid var(--line); }
  .tabs button { font:inherit; padding:8px 14px; border:1px solid transparent; border-bottom:none; background:none; cursor:pointer; border-radius:8px 8px 0 0; color:var(--muted); }
  .tabs button.on { background:var(--card); border-color:var(--line); color:var(--ink); font-weight:600; margin-bottom:-1px; }
  .tabs .count { display:inline-block; min-width:20px; padding:0 6px; margin-left:6px; border-radius:999px; background:#eef2f6; font-size:12px; text-align:center; }
  section { background:var(--card); border:1px solid var(--line); border-top:none; border-radius:0 0 10px 10px; padding:16px 18px; overflow-x:auto; }
  .toolbar { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:12px; }
  input[type=search], select { font:inherit; font-size:14px; padding:6px 10px; border:1px solid var(--line); border-radius:6px; }
  input[type=search] { min-width:240px; }
  button.act { font:inherit; font-size:13px; padding:5px 10px; border-radius:6px; border:1px solid var(--line); background:#fff; cursor:pointer; }
  button.act:disabled { opacity:.5; cursor:not-allowed; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:8px 6px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:600; white-space:nowrap; }
  td.num { text-align:right; font-variant-numeric:tabular-nums; }
  .mono { font-family:ui-monospace,Consolas,monospace; font-size:12px; }
  .muted { color:var(--muted); }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; font-weight:600; background:#eef2f6; white-space:nowrap; }
  .s-active, .s-completed, .o-recovered, .t-ok { background:#dcfae6; color:var(--ok); }
  .s-pending { background:#eff4ff; color:#1849a9; }
  .s-past_due, .o-retrying { background:#fef0c7; color:var(--warn); }
  .s-first_failed, .s-stopped, .s-cancelled, .o-stopped, .o-cancelled, .o-no_retry, .t-fail { background:#fee4e2; color:var(--bad); }
  .run { border:1px solid var(--line); border-radius:8px; padding:12px 14px; margin-bottom:12px; }
  .run h3 { margin:0 0 4px; font-size:14px; display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
  .meter { display:flex; gap:3px; margin:8px 0; }
  .meter span { width:22px; height:8px; border-radius:2px; background:#eef2f6; }
  .meter span.f { background:var(--bad); }
  .meter span.s { background:var(--ok); }
  .empty { padding:24px; text-align:center; color:var(--muted); }
  #banner .notice { border-left:4px solid var(--warn); background:#fffaeb; padding:10px 14px; border-radius:6px; font-size:14px; }
  #banner .notice.bad { border-color:var(--bad); background:#fef3f2; }
  #banner .notice.ok { border-color:var(--ok); background:#ecfdf3; }
</style>
</head>
<body>
<header>
  <h1>Billing admin</h1>
  <span class="env" id="env"></span>
  <a href="/">Demo page</a>
</header>
<main>
  <div id="banner"></div>
  <div class="tiles" id="tiles"></div>
  <div>
    <div class="tabs" id="tabs">
      <button data-tab="subscribers" class="on">Subscribers<span class="count" id="c-subscribers">0</span></button>
      <button data-tab="transactions">Transaction log<span class="count" id="c-transactions">0</span></button>
      <button data-tab="retries">Retries<span class="count" id="c-retries">0</span></button>
    </div>
    <section>
      <div class="toolbar">
        <input type="search" id="q" placeholder="Search trade no. or email">
        <select id="filter"></select>
        <span class="muted" id="updated" style="margin-left:auto;font-size:12px"></span>
      </div>
      <div id="view"></div>
    </section>
  </div>
</main>

<script>
var data = null;
var tab = (location.hash || '#subscribers').slice(1);
var FILTERS = {
  subscribers: [['', 'All statuses'], ['active', 'Active'], ['pending', 'Pending'], ['past_due', 'Past due'], ['first_failed', 'First charge failed'], ['stopped', 'Stopped'], ['cancelled', 'Cancelled'], ['completed', 'Completed']],
  transactions: [['', 'All results'], ['ok', 'Succeeded'], ['fail', 'Failed'], ['first', 'First charge'], ['period', 'Period charge'], ['reconcile', 'Found by reconciliation']],
  retries: [['', 'All outcomes'], ['retrying', 'Retrying'], ['recovered', 'Recovered'], ['stopped', 'Stopped'], ['cancelled', 'Cancelled'], ['no_retry', 'No retry (first charge)']]
};
var OUTCOME = { retrying: 'Retrying', recovered: 'Recovered', stopped: 'Stopped by ECPay', cancelled: 'Cancelled', no_retry: 'No retry' };

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function twd(n) { return 'TWD ' + Number(n || 0).toLocaleString('en-US'); }
function when(iso) { return iso ? new Date(iso).toLocaleString() : ''; }
function flash(html, kind) { document.getElementById('banner').innerHTML = html ? '<div class="notice ' + (kind || '') + '">' + html + '</div>' : ''; }
function matches(q) {
  var needle = document.getElementById('q').value.trim().toLowerCase();
  if (!needle) return true;
  return q.some(function (v) { return String(v || '').toLowerCase().indexOf(needle) >= 0; });
}

function renderTiles() {
  var s = data.summary;
  var tiles = [['Subscribers', s.subscribers], ['Active', s.active], ['Past due', s.pastDue], ['Stopped / cancelled', s.stoppedOrCancelled],
    ['Transactions', s.transactions], ['Failed transactions', s.failedTransactions], ['Collected', twd(s.collected)], ['Open retries', s.openRetries]];
  document.getElementById('tiles').innerHTML = tiles.map(function (t) {
    return '<div class="tile"><div class="label">' + esc(t[0]) + '</div><div class="value">' + esc(t[1]) + '</div></div>';
  }).join('');
  document.getElementById('c-subscribers').textContent = data.subscribers.length;
  document.getElementById('c-transactions').textContent = data.transactions.length;
  document.getElementById('c-retries').textContent = data.retries.length;
  document.getElementById('env').textContent = 'Environment: ' + data.env + ' \u00b7 MerchantID ' + data.merchantId;
  document.getElementById('updated').textContent = 'Updated ' + new Date(data.generatedAt).toLocaleTimeString() + ' \u00b7 refreshes every 10 s';
}

function renderSubscribers(f) {
  var rows = data.subscribers.filter(function (s) { return (!f || s.status === f) && matches([s.tradeNo, s.email, s.planName]); });
  if (!rows.length) return '<div class="empty">No subscribers match.</div>';
  return '<table><tr><th>Trade no.</th><th>Email</th><th>Plan</th><th>Status</th><th>Access</th><th>Charges</th><th class="num">Paid</th><th>Card</th><th>Created</th><th>Last charge</th><th>Last reconciled</th><th></th></tr>' +
    rows.map(function (s) {
      return '<tr><td class="mono">' + esc(s.tradeNo) + '</td><td>' + esc(s.email) + '</td>' +
        '<td>' + esc(s.planName) + '<br><span class="muted">' + twd(s.amount) + '</span></td>' +
        '<td><span class="badge s-' + esc(s.status) + '">' + esc(s.status) + '</span>' + (s.lastRtnMsg ? '<br><span class="muted">' + esc(s.lastRtnMsg) + '</span>' : '') + '</td>' +
        '<td>' + (s.hasAccess ? 'on' : 'off') + '</td>' +
        '<td>' + s.totalSuccessTimes + ' / ' + s.execTimes + (s.consecutiveFailures ? '<br><span style="color:var(--bad)">' + s.consecutiveFailures + ' failed in a row</span>' : '') + '</td>' +
        '<td class="num">' + twd(s.paidTotal) + '</td>' +
        '<td class="mono">' + (s.card4no ? '**** ' + esc(s.card4no) : '') + '</td>' +
        '<td>' + esc(when(s.createdAt)) + '</td><td>' + esc(when(s.lastChargeAt)) + '</td><td>' + esc(when(s.lastReconciledAt)) + '</td>' +
        '<td><button class="act" data-act="reconcile" data-id="' + esc(s.tradeNo) + '">Query ECPay</button></td></tr>';
    }).join('') + '</table>';
}

function renderTransactions(f) {
  var rows = data.transactions.filter(function (t) {
    var pass = !f || (f === 'ok' && t.success) || (f === 'fail' && !t.success) || t.source === f;
    return pass && matches([t.tradeNo, t.email, t.gwsr, t.rtnCode]);
  });
  if (!rows.length) return '<div class="empty">No transactions match.</div>';
  return '<table><tr><th>Received</th><th>Trade no.</th><th>Email</th><th>Type</th><th>Result</th><th class="num">Amount</th><th>gwsr</th><th>ECPay process date</th><th>Simulated</th></tr>' +
    rows.map(function (t) {
      return '<tr><td>' + esc(when(t.receivedAt)) + '</td><td class="mono">' + esc(t.tradeNo) + '</td><td>' + esc(t.email) + '</td>' +
        '<td>' + esc(t.source) + '</td>' +
        '<td><span class="badge ' + (t.success ? 't-ok' : 't-fail') + '">' + (t.success ? 'Succeeded' : 'Failed') + '</span> <span class="mono">' + esc(t.rtnCode) + '</span><br><span class="muted">' + esc(t.rtnMsg) + '</span></td>' +
        '<td class="num">' + twd(t.amount) + '</td><td class="mono">' + esc(t.gwsr || '') + '</td><td>' + esc(t.processDate || '') + '</td>' +
        '<td>' + (t.simulated ? 'yes' : 'no') + '</td></tr>';
    }).join('') + '</table>';
}

function renderRetries(f) {
  var runs = data.retries.filter(function (r) { return (!f || r.outcome === f) && matches([r.tradeNo, r.email]); });
  var intro = '<p class="muted" style="margin-top:0;font-size:13px">A failed period charge puts the subscription past due and ECPay tries again on its schedule. After ' +
    (data.retries[0] ? data.retries[0].maxAttempts : 6) + ' failures in a row ECPay stops the schedule. A failed first charge is never retried: the customer needs a new order.</p>';
  if (!runs.length) return intro + '<div class="empty">No failed charges' + (f ? ' with this outcome' : '') + '.</div>';
  return intro + runs.map(function (r) {
    var meter = '';
    if (r.outcome !== 'no_retry') {
      for (var i = 0; i < r.maxAttempts; i++) meter += '<span class="' + (i < r.failedAttempts ? 'f' : '') + '"></span>';
      if (r.outcome === 'recovered') meter += '<span class="s" title="recovered"></span>';
    }
    return '<div class="run"><h3><span class="mono">' + esc(r.tradeNo) + '</span><span class="muted" style="font-weight:400">' + esc(r.email) + ' \u00b7 ' + esc(r.planName) + '</span>' +
      '<span class="badge o-' + esc(r.outcome) + '">' + esc(OUTCOME[r.outcome] || r.outcome) + '</span>' +
      '<span class="muted" style="font-weight:400">' + r.failedAttempts + (r.outcome === 'no_retry' ? ' failed first charge' : ' of ' + r.maxAttempts + ' failed attempts') + '</span></h3>' +
      (meter ? '<div class="meter">' + meter + '</div>' : '') +
      '<table><tr><th>#</th><th>Type</th><th>Result</th><th>ECPay process date</th><th>Received</th><th>Simulated</th></tr>' +
      r.attempts.map(function (a) {
        return '<tr><td>' + a.n + '</td><td>' + esc(a.source) + '</td><td><span class="badge ' + (a.success ? 't-ok' : 't-fail') + '">' + (a.success ? 'Succeeded' : 'Failed') + '</span> <span class="mono">' + esc(a.rtnCode) + '</span> ' + esc(a.rtnMsg) + '</td>' +
          '<td>' + esc(a.processDate || '') + '</td><td>' + esc(when(a.receivedAt)) + '</td><td>' + (a.simulated ? 'yes' : 'no') + '</td></tr>';
      }).join('') + '</table></div>';
  }).join('');
}

function renderFilter() {
  var sel = document.getElementById('filter');
  var keep = sel.getAttribute('data-tab') === tab ? sel.value : '';
  sel.innerHTML = FILTERS[tab].map(function (o) { return '<option value="' + o[0] + '">' + esc(o[1]) + '</option>'; }).join('');
  sel.value = keep;
  sel.setAttribute('data-tab', tab);
}

function render() {
  if (!data) return;
  if (!FILTERS[tab]) tab = 'subscribers';
  Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) { b.className = b.getAttribute('data-tab') === tab ? 'on' : ''; });
  renderFilter();
  renderTiles();
  var f = document.getElementById('filter').value;
  var view = document.getElementById('view');
  view.innerHTML = tab === 'subscribers' ? renderSubscribers(f) : tab === 'transactions' ? renderTransactions(f) : renderRetries(f);
}

function load() {
  return fetch('/api/admin').then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }).then(function (d) { data = d; render(); })
    .catch(function (e) { flash('Could not load admin data: ' + esc(e.message), 'bad'); });
}

document.getElementById('tabs').addEventListener('click', function (ev) {
  var b = ev.target.closest('button');
  if (!b) return;
  tab = b.getAttribute('data-tab');
  history.replaceState(null, '', '#' + tab);
  document.getElementById('q').value = '';
  render();
});
document.getElementById('q').addEventListener('input', render);
document.getElementById('filter').addEventListener('change', render);
document.getElementById('view').addEventListener('click', function (ev) {
  var b = ev.target.closest('button[data-act=reconcile]');
  if (!b) return;
  var id = b.getAttribute('data-id');
  b.disabled = true;
  fetch('/api/subscriptions/' + encodeURIComponent(id) + '/reconcile', { method: 'POST' }).then(function (r) {
    return r.json().then(function (d) { if (!r.ok) throw new Error(d.message || ('HTTP ' + r.status)); return d; });
  }).then(function (r) {
    flash('Query result for <span class="mono">' + esc(id) + '</span>: ' + esc(r.note || ('status ' + r.sub.status + ', ' + r.added + ' new charge(s)')), r.info && r.info.rtnCode === '1' ? 'ok' : '');
  }).catch(function (e) { flash(esc(e.message), 'bad'); }).then(function () { b.disabled = false; load(); });
});

load();
setInterval(load, 10000);
</script>
</body>
</html>`;
