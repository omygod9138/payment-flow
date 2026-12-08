import type { PeriodType } from '../plans.js';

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
}

export interface CallbackLogEntry {
  at: string;
  route: string;
  outcome: string;
  body: Record<string, string>;
}

export interface Db {
  subscriptions: Subscription[];
  charges: Charge[];
  callbackLog: CallbackLogEntry[];
}

/** Where the store keeps its data. Both methods are synchronous, so one request never interleaves two writes. */
export interface Persistence {
  load(): Db | undefined;
  save(db: Db): void;
}

/** Keeps data in memory only (tests). */
export function memoryPersistence(): Persistence {
  let saved: string | undefined;
  return {
    load: () => (saved ? (JSON.parse(saved) as Db) : undefined),
    save: (db) => {
      saved = JSON.stringify(db);
    },
  };
}

/**
 * Store for the POC. The NestJS server keeps it in a JSON file (store-file.ts).
 * The Worker keeps it in one SQLite-backed Durable Object (src/worker/index.ts).
 * Replace with a real database for production and put a unique index on Charge.key.
 */
export class Store {
  private db: Db;

  constructor(private readonly persistence: Persistence) {
    this.db = persistence.load() ?? { subscriptions: [], charges: [], callbackLog: [] };
  }

  private save() {
    this.persistence.save(this.db);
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
