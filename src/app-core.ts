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
