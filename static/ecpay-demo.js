// Browser-only ECPay recurring demo for GitHub Pages.
// STAGE ONLY: it uses ECPay's public test merchant keys (https://developers.ecpay.com.tw/64471/).
// Never put real keys in a static page: anyone can read them.
export const STAGE = Object.freeze({
  merchantId: '3002607',
  hashKey: 'pwFHCqoQZGmho4w6',
  hashIV: 'EkRm7iFT261dpevs',
  checkout: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5',
  query: 'https://payment-stage.ecpay.com.tw/Cashier/QueryCreditCardPeriodInfo',
  action: 'https://payment-stage.ecpay.com.tw/Cashier/CreditCardPeriodAction',
});

const MAX_FAILURES = 6;

/** Same algorithm as src/ecpay/check-mac-value.ts, with Web Crypto. */
export async function checkMacValue(params, hashKey = STAGE.hashKey, hashIV = STAGE.hashIV) {
  const query = Object.keys(params)
    .filter((k) => k !== 'CheckMacValue')
    .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
    .map((k) => k + '=' + params[k])
    .join('&');
  const encoded = encodeURIComponent('HashKey=' + hashKey + '&' + query + '&HashIV=' + hashIV)
    .replace(/%20/g, '+')
    .replace(/~/g, '%7e')
    .replace(/'/g, '%27')
    .toLowerCase();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(encoded));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export async function sign(params) {
  return { ...params, CheckMacValue: await checkMacValue(params) };
}

export async function isValidMac(body) {
  return (await checkMacValue(body)) === String(body.CheckMacValue || '').toUpperCase();
}

export function taipeiNow(date = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((x) => [x.type, x.value]),
  );
  return p.year + '/' + p.month + '/' + p.day + ' ' + p.hour + ':' + p.minute + ':' + p.second;
}

export function newTradeNo() {
  const rand = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return ('SUB' + Date.now().toString(36) + rand).toUpperCase().slice(0, 20);
}

/** Signed AioCheckOut/V5 fields. pageUrl is this page's URL without query. */
export async function buildCheckout(sub, plan, pageUrl) {
  return sign({
    MerchantID: STAGE.merchantId,
    MerchantTradeNo: sub.tradeNo,
    MerchantTradeDate: taipeiNow(),
    PaymentType: 'aio',
    TotalAmount: String(plan.amount),
    TradeDesc: 'Subscription',
    ItemName: plan.name,
    ChoosePayment: 'Credit',
    EncryptType: '1',
    PeriodAmount: String(plan.amount),
    PeriodType: plan.periodType,
    Frequency: String(plan.frequency),
    ExecTimes: String(plan.execTimes),
    // GitHub Pages cannot receive these POSTs. They are required by ECPay, so they point at the page.
    ReturnURL: pageUrl + '#ecpay-first',
    PeriodReturnURL: pageUrl + '#ecpay-period',
    ClientBackURL: pageUrl + '?back=' + sub.tradeNo,
    NeedExtraPaidInfo: 'Y',
    CustomField1: plan.id,
  });
}

export async function buildQuery(tradeNo) {
  return sign({ MerchantID: STAGE.merchantId, MerchantTradeNo: tradeNo, TimeStamp: String(Math.floor(Date.now() / 1000)) });
}

export async function buildCancel(tradeNo) {
  return sign({ MerchantID: STAGE.merchantId, MerchantTradeNo: tradeNo, Action: 'Cancel', TimeStamp: String(Math.floor(Date.now() / 1000)) });
}

/** A signed callback body shaped like ECPay's, with SimulatePaid=1. */
export async function simulatedCallback(sub, kind, ok) {
  const now = taipeiNow();
  const gwsr = String(Math.floor(Math.random() * 1e8));
  const common = {
    MerchantID: STAGE.merchantId, MerchantTradeNo: sub.tradeNo, StoreID: '',
    RtnCode: ok ? '1' : '10100248', RtnMsg: ok ? 'Succeeded' : 'Simulated decline', SimulatePaid: '1',
    CustomField1: sub.planId, CustomField2: '', CustomField3: '', CustomField4: '',
  };
  // Each simulated period charge gets its own day, like real schedule runs.
  const runs = sub.totalSuccessTimes + sub.consecutiveFailures;
  const processDate = taipeiNow(new Date(Date.now() + runs * 86400000));
  const body = kind === 'first'
    ? { ...common, TradeNo: ('2412' + gwsr).slice(0, 20), TradeAmt: String(sub.amount), PaymentDate: now,
        PaymentType: 'Credit_CreditCard', PaymentTypeChargeFee: '0', TradeDate: now, gwsr, card4no: '2222' }
    : { ...common, PeriodType: sub.periodType, Frequency: String(sub.frequency), ExecTimes: String(sub.execTimes),
        Amount: String(sub.amount), gwsr: ok ? gwsr : '', ProcessDate: processDate, AuthCode: ok ? '777777' : '',
        FirstAuthAmount: String(sub.amount), TotalSuccessTimes: String(sub.totalSuccessTimes + (ok ? 1 : 0)) };
  return sign(body);
}

/**
 * The same rules as src/billing/billing.service.ts, on a plain state object:
 * { subscriptions: [], charges: [], callbackLog: [] }. Returns the outcome text.
 */
export async function applyCallback(db, kind, body) {
  const log = (outcome) => {
    db.callbackLog.unshift({ at: new Date().toISOString(), route: kind, outcome, body });
    db.callbackLog = db.callbackLog.slice(0, 30);
    return outcome;
  };
  if (!(await isValidMac(body))) return log('rejected: invalid CheckMacValue (HTTP 400)');
  const sub = db.subscriptions.find((s) => s.tradeNo === body.MerchantTradeNo);
  if (!sub) return log('ignored: unknown MerchantTradeNo');
  const success = body.RtnCode === '1';
  const amount = Number(kind === 'first' ? body.TradeAmt : body.Amount);
  if (success && amount !== sub.amount) return log('ignored: amount mismatch');
  const gwsr = body.gwsr || '';
  const key = kind === 'first'
    ? 'first:' + sub.tradeNo
    : success && gwsr ? 'gwsr:' + sub.tradeNo + ':' + gwsr
      : 'period:' + sub.tradeNo + ':' + body.ProcessDate + ':' + body.RtnCode + ':' + body.TotalSuccessTimes;
  if (db.charges.some((c) => c.key === key)) return log('duplicate: already processed');
  db.charges.push({
    key, tradeNo: sub.tradeNo, source: kind, success, rtnCode: body.RtnCode, rtnMsg: body.RtnMsg, amount,
    gwsr: gwsr || undefined, processDate: body.PaymentDate || body.ProcessDate, simulated: body.SimulatePaid === '1',
    receivedAt: new Date().toISOString(),
  });
  if (sub.status === 'cancelled') return log('recorded: subscription is cancelled');

  if (kind === 'first') {
    if (success) {
      Object.assign(sub, { status: 'active', card4no: body.card4no, totalSuccessTimes: 1, consecutiveFailures: 0, lastRtnMsg: body.RtnMsg });
      return log('activated');
    }
    Object.assign(sub, { status: 'first_failed', lastRtnMsg: body.RtnMsg });
    return log('first charge failed');
  }
  if (success) {
    const total = Math.max(sub.totalSuccessTimes + 1, Number(body.TotalSuccessTimes || 0));
    Object.assign(sub, { status: total >= sub.execTimes ? 'completed' : 'active', totalSuccessTimes: total, consecutiveFailures: 0, lastRtnMsg: body.RtnMsg });
    return log(total >= sub.execTimes ? 'charged: schedule completed' : 'charged');
  }
  sub.consecutiveFailures += 1;
  sub.status = sub.consecutiveFailures >= MAX_FAILURES ? 'stopped' : 'past_due';
  sub.lastRtnMsg = body.RtnMsg;
  return log(sub.status === 'stopped' ? 'charge failed: ECPay stops the schedule' : 'charge failed: past due');
}
