import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PeriodType } from '../plans.js';
import type { OrderSnapshot } from '../shopify/order-snapshot.js';

export type SubscriptionStatus =
  | 'pending' // order created, no successful first charge yet
  | 'active' // last charge succeeded, access is on
  | 'past_due' // a period charge failed, access is off until a charge succeeds
  | 'first_failed' // first charge failed: ECPay starts no schedule, a new order is needed
  | 'cancelled' // we cancelled it at ECPay (permanent)
  | 'stopped' // ECPay terminated it (for example after 6 failed charges)
  | 'completed'; // all ExecTimes charges ran

export interface Subscription {
  tradeNo: string; // MerchantTradeNo
  /** 'plan': picked on our page. 'order': "subscribe to this order" from the Shopify cart. */
  kind?: 'plan' | 'order';
  planId: string;
  email: string;
  amount: number;
  periodType: PeriodType;
  frequency: number;
  execTimes: number;
  status: SubscriptionStatus;
  createdAt: string;
  activatedAt?: string;
  ecpayTradeNo?: string;
  card4no?: string;
  totalSuccessTimes: number;
  consecutiveFailures: number;
  lastRtnMsg?: string;
  lastReconciledAt?: string;
  cancelledAt?: string;
  /** kind 'order' only: the cart items, locked prices and shipping details. */
  order?: OrderSnapshot;
}

export interface Charge {
  key: string; // idempotency key
  tradeNo: string;
  source: 'first' | 'period' | 'reconcile';
  success: boolean;
  rtnCode: string;
  rtnMsg: string;
  amount: number;
  gwsr?: string;
  processDate?: string;
  simulated: boolean;
  receivedAt: string;
  /** kind 'order' only: the Shopify order created for this charge. */
  shopifyOrderId?: string;
  shopifyOrderName?: string;
  shopifyError?: string;
}

export interface CallbackLogEntry {
  at: string;
  route: string;
  outcome: string;
  body: Record<string, string>;
}

interface Db {
  subscriptions: Subscription[];
  charges: Charge[];
  callbackLog: CallbackLogEntry[];
}

/**
 * JSON file store for the POC. All writes are synchronous, so one Node process
 * never interleaves two writes. Replace with a real database for production and
 * put a unique index on Charge.key.
 */
export class Store {
  private db: Db;

  constructor(private readonly file: string) {
    this.db = existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as Db)
      : { subscriptions: [], charges: [], callbackLog: [] };
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.db, null, 2));
    renameSync(tmp, this.file);
  }

  listSubscriptions(): Subscription[] {
    return [...this.db.subscriptions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getSubscription(tradeNo: string): Subscription | undefined {
    return this.db.subscriptions.find((s) => s.tradeNo === tradeNo);
  }

  insertSubscription(sub: Subscription) {
    this.db.subscriptions.push(sub);
    this.save();
  }

  updateSubscription(tradeNo: string, patch: Partial<Subscription>): Subscription {
    const sub = this.getSubscription(tradeNo);
    if (!sub) throw new Error(`Unknown subscription ${tradeNo}`);
    Object.assign(sub, patch);
    this.save();
    return sub;
  }

  hasCharge(key: string): boolean {
    return this.db.charges.some((c) => c.key === key);
  }

  findChargeByGwsr(tradeNo: string, gwsr: string): Charge | undefined {
    return this.db.charges.find((c) => c.tradeNo === tradeNo && c.gwsr === gwsr);
  }

  /** Returns false when the key exists (duplicate callback). */
  insertCharge(charge: Charge): boolean {
    if (this.hasCharge(charge.key)) return false;
    this.db.charges.push(charge);
    this.save();
    return true;
  }

  updateCharge(key: string, patch: Partial<Charge>): Charge {
    const charge = this.db.charges.find((c) => c.key === key);
    if (!charge) throw new Error(`Unknown charge ${key}`);
    Object.assign(charge, patch);
    this.save();
    return charge;
  }

  chargesFor(tradeNo: string): Charge[] {
    return this.db.charges.filter((c) => c.tradeNo === tradeNo);
  }

  logCallback(entry: CallbackLogEntry) {
    this.db.callbackLog.unshift(entry);
    this.db.callbackLog = this.db.callbackLog.slice(0, 200);
    this.save();
  }

  callbackLog(): CallbackLogEntry[] {
    return this.db.callbackLog;
  }
}

export const STORE = Symbol('STORE');
