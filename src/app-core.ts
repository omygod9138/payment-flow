/**
 * Request logic shared by the NestJS server and the Cloudflare Worker.
 * No framework code here: only plain data in and out.
 */
import { randomBytes } from 'node:crypto';
import type { BillingService } from './billing/billing.service.js';
import type { Store } from './billing/store.js';
import type { AppConfig } from './config.js';
import { type EcpayClient, taipeiNow } from './ecpay/ecpay.client.js';
import { badRequest, forbidden, HttpError } from './http-error.js';
import { PLANS } from './plans.js';

export interface AppDeps {
  config: AppConfig;
  store: Store;
  billing: BillingService;
  ecpay: EcpayClient;
}

export type CallbackKind = 'first' | 'period';

export function asStrings(body: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((body ?? {}) as Record<string, unknown>)) out[k] = String(v ?? '');
  return out;
}

/** GET /api/state */
export function stateView({ config, store, billing }: AppDeps) {
  return {
    env: config.env,
    merchantId: config.merchantId,
    appUrl: config.appUrl,
    callbacksReachable: !/localhost|127\.0\.0\.1|^http:\/\/\d/.test(config.appUrl),
    devTools: config.devTools,
    plans: PLANS,
    subscriptions: store.listSubscriptions().map((s) => ({
      ...s,
      hasAccess: billing.hasAccess(s),
      charges: store.chargesFor(s.tradeNo),
    })),
    callbackLog: store.callbackLog().slice(0, 30),
  };
}

/** ECPay stops a schedule after this many failed charges in a row (same rule as BillingService). */
export const ECPAY_MAX_ATTEMPTS = 6;

export type RetryOutcome =
  | 'recovered' // a later charge succeeded
  | 'retrying' // still past due, ECPay will try again
  | 'stopped' // ECPay gave up (6 failures in a row)
  | 'cancelled' // we cancelled while it was failing
  | 'no_retry'; // the first charge failed: ECPay starts no schedule, so nothing retries

/** GET /api/admin: subscribers, every charge, and failed charges grouped into retry runs. */
export function adminView({ config, store, billing }: AppDeps) {
  const subs = store.listSubscriptions();
  const planName = (id: string) => PLANS.find((p) => p.id === id)?.name ?? id;

  const subscribers = subs.map((s) => {
    const charges = store.chargesFor(s.tradeNo);
    return {
      tradeNo: s.tradeNo,
      email: s.email,
      planId: s.planId,
      planName: planName(s.planId),
      amount: s.amount,
      status: s.status,
      hasAccess: billing.hasAccess(s),
      card4no: s.card4no,
      totalSuccessTimes: s.totalSuccessTimes,
      execTimes: s.execTimes,
      consecutiveFailures: s.consecutiveFailures,
      paidTotal: charges.filter((c) => c.success).reduce((sum, c) => sum + c.amount, 0),
      lastChargeAt: charges.length ? charges[charges.length - 1].receivedAt : undefined,
      createdAt: s.createdAt,
      activatedAt: s.activatedAt,
      cancelledAt: s.cancelledAt,
      lastReconciledAt: s.lastReconciledAt,
      lastRtnMsg: s.lastRtnMsg,
    };
  });

  const bySub = new Map(subs.map((s) => [s.tradeNo, s]));
  const transactions = subs
    .flatMap((s) => store.chargesFor(s.tradeNo))
    .map((c) => ({ ...c, email: bySub.get(c.tradeNo)?.email ?? '', planName: planName(bySub.get(c.tradeNo)?.planId ?? '') }))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));

  // A retry run is a streak of failed charges on one subscription, ended by a success or still open.
  const retries: Array<{
    tradeNo: string;
    email: string;
    planName: string;
    attempts: Array<{ n: number; source: string; success: boolean; rtnCode: string; rtnMsg: string; processDate?: string; receivedAt: string; simulated: boolean }>;
    failedAttempts: number;
    maxAttempts: number;
    outcome: RetryOutcome;
    startedAt: string;
    endedAt?: string;
  }> = [];
  for (const s of subs) {
    const charges = [...store.chargesFor(s.tradeNo)].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    let run: (typeof retries)[number] | undefined;
    for (const c of charges) {
      if (!c.success) {
        if (!run) {
          run = { tradeNo: s.tradeNo, email: s.email, planName: planName(s.planId), attempts: [], failedAttempts: 0, maxAttempts: ECPAY_MAX_ATTEMPTS, outcome: 'retrying', startedAt: c.receivedAt };
          retries.push(run);
        }
        run.failedAttempts++;
        run.attempts.push({ n: run.attempts.length + 1, source: c.source, success: false, rtnCode: c.rtnCode, rtnMsg: c.rtnMsg, processDate: c.processDate, receivedAt: c.receivedAt, simulated: c.simulated });
        if (c.source === 'first') {
          run.outcome = 'no_retry';
          run.endedAt = c.receivedAt;
          run = undefined;
        }
      } else if (run) {
        run.attempts.push({ n: run.attempts.length + 1, source: c.source, success: true, rtnCode: c.rtnCode, rtnMsg: c.rtnMsg, processDate: c.processDate, receivedAt: c.receivedAt, simulated: c.simulated });
        run.outcome = 'recovered';
        run.endedAt = c.receivedAt;
        run = undefined;
      }
    }
    if (run) {
      // Still open: the subscription status says what happens next.
      if (s.status === 'stopped' || run.failedAttempts >= ECPAY_MAX_ATTEMPTS) run.outcome = 'stopped';
      else if (s.status === 'cancelled') run.outcome = 'cancelled';
      else run.outcome = 'retrying';
      if (run.outcome !== 'retrying') run.endedAt = run.attempts[run.attempts.length - 1].receivedAt;
    }
  }
  retries.sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  const count = (st: string) => subs.filter((s) => s.status === st).length;
  return {
    env: config.env,
    merchantId: config.merchantId,
    generatedAt: new Date().toISOString(),
    summary: {
      subscribers: subs.length,
      active: count('active'),
      pastDue: count('past_due'),
      stoppedOrCancelled: count('stopped') + count('cancelled'),
      transactions: transactions.length,
      failedTransactions: transactions.filter((t) => !t.success).length,
      collected: transactions.filter((t) => t.success).reduce((sum, t) => sum + t.amount, 0),
      openRetries: retries.filter((r) => r.outcome === 'retrying').length,
    },
    subscribers,
    transactions,
    retries,
  };
}

/** POST /api/subscriptions */
export function createSubscription({ billing }: AppDeps, body: { planId?: string; email?: string } | undefined) {
  const sub = billing.createSubscription(body?.planId ?? '', body?.email ?? '');
  return { tradeNo: sub.tradeNo, checkoutUrl: `/checkout/${sub.tradeNo}` };
}

/**
 * ReturnURL / PeriodReturnURL. Throws HttpError 400 on a bad CheckMacValue.
 * The caller replies HTTP 200 with exactly "1|OK".
 */
export function processServerCallback({ ecpay, billing, store }: AppDeps, kind: CallbackKind, body: Record<string, string>): string {
  if (!ecpay.verify(body)) {
    store.logCallback({ at: new Date().toISOString(), route: kind, outcome: 'rejected: invalid CheckMacValue', body });
    throw badRequest('Invalid CheckMacValue');
  }
  const outcome = kind === 'first' ? billing.handleFirstResult(body) : billing.handlePeriodResult(body);
  console.log(`[ecpay] ${kind} ${body.MerchantTradeNo}: ${outcome}`);
  store.logCallback({ at: new Date().toISOString(), route: kind, outcome, body });
  return outcome;
}

/** OrderResultURL: the customer's browser comes back. Display only, never grants access. Returns the redirect target. */
export function processResultCallback({ ecpay, store }: AppDeps, body: Record<string, string>): string {
  const valid = ecpay.verify(body);
  store.logCallback({
    at: new Date().toISOString(),
    route: 'result (browser)',
    outcome: valid ? `browser returned, RtnCode=${body.RtnCode}` : 'invalid CheckMacValue',
    body,
  });
  const params = new URLSearchParams({
    tradeNo: body.MerchantTradeNo ?? '',
    result: valid ? (body.RtnCode ?? '') : 'invalid',
    msg: body.RtnMsg ?? '',
  });
  return `/?${params}`;
}

/** Dev only: a correctly signed fake ECPay callback for an existing subscription. */
export function simulatedCallback(
  { config, store, ecpay }: AppDeps,
  body: { tradeNo?: string; kind?: string; success?: boolean } | undefined,
): { kind: CallbackKind; payload: Record<string, string> } {
  if (!config.devTools) throw forbidden('Dev tools are off');
  const sub = store.getSubscription(body?.tradeNo ?? '');
  if (!sub) throw forbidden('Unknown subscription');
  const kind: CallbackKind = body?.kind === 'first' ? 'first' : 'period';
  const ok = body?.success !== false;
  const now = taipeiNow();
  const gwsr = String(Math.floor(Math.random() * 1e8));
  const common = {
    MerchantID: config.merchantId,
    MerchantTradeNo: sub.tradeNo,
    StoreID: '',
    RtnCode: ok ? '1' : '10100248',
    RtnMsg: ok ? 'Succeeded' : 'Simulated decline',
    SimulatePaid: '1',
    CustomField1: sub.planId,
    CustomField2: '',
    CustomField3: '',
    CustomField4: '',
  };
  // Each simulated period charge gets its own day, like real schedule runs.
  const runs = sub.totalSuccessTimes + sub.consecutiveFailures;
  const processDate = taipeiNow(new Date(Date.now() + runs * 86_400_000));
  const payload: Record<string, string> =
    kind === 'first'
      ? {
          ...common,
          TradeNo: `2412${randomBytes(4).toString('hex')}`.slice(0, 20),
          TradeAmt: String(sub.amount),
          PaymentDate: now,
          PaymentType: 'Credit_CreditCard',
          PaymentTypeChargeFee: '0',
          TradeDate: now,
          gwsr,
          card4no: '2222',
        }
      : {
          ...common,
          PeriodType: sub.periodType,
          Frequency: String(sub.frequency),
          ExecTimes: String(sub.execTimes),
          Amount: String(sub.amount),
          gwsr: ok ? gwsr : '',
          ProcessDate: processDate,
          AuthCode: ok ? '777777' : '',
          FirstAuthAmount: String(sub.amount),
          TotalSuccessTimes: String(sub.totalSuccessTimes + (ok ? 1 : 0)),
        };
  payload.CheckMacValue = ecpay.sign(payload);
  return { kind, payload };
}

export { HttpError };
