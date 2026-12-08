/**
 * Cloudflare Worker entry (Workers Free plan).
 *
 * All requests go to one SQLite-backed Durable Object named "main". It runs one request
 * at a time, so callback handling stays idempotent like the single NestJS process.
 * A daily Cron Trigger runs reconciliation (query only, never charges).
 *
 * Deploy: npm run worker:deploy   (see README "Cloudflare Worker")
 */
import { BillingService } from '../billing/billing.service.js';
import { Store, type Db } from '../billing/store.js';
import { loadConfig } from '../config.js';
import { EcpayClient } from '../ecpay/ecpay.client.js';
import { handle } from './router.js';

// Minimal Workers types, so the normal `tsc` build compiles this file without @cloudflare/workers-types.
interface SqlStorage {
  exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> };
}
interface DurableObjectState {
  storage: { sql: SqlStorage };
}
interface DurableObjectStub {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}
interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Env {
  ECPAY_POC: DurableObjectNamespace;
  ECPAY_ENV?: string;
  ECPAY_MERCHANT_ID?: string;
  ECPAY_HASH_KEY?: string;
  ECPAY_HASH_IV?: string;
  /** Optional. Defaults to the URL the request came in on. */
  APP_URL?: string;
  DEV_TOOLS?: string;
}

const envVars = (env: Env, origin: string) => ({
  ECPAY_ENV: env.ECPAY_ENV,
  ECPAY_MERCHANT_ID: env.ECPAY_MERCHANT_ID,
  ECPAY_HASH_KEY: env.ECPAY_HASH_KEY,
  ECPAY_HASH_IV: env.ECPAY_HASH_IV,
  APP_URL: env.APP_URL || origin,
  DEV_TOOLS: env.DEV_TOOLS,
  RECONCILE_INTERVAL_MS: '0', // the Cron Trigger runs it instead
});

export class EcpayPocStore {
  private readonly store: Store;

  constructor(
    state: DurableObjectState,
    private readonly env: Env,
  ) {
    const sql = state.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    this.store = new Store({
      load: () => {
        const rows = sql.exec('SELECT v FROM kv WHERE k = ?', 'db').toArray();
        return rows.length ? (JSON.parse(String(rows[0].v)) as Db) : undefined;
      },
      save: (db) => {
        sql.exec(
          'INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
          'db',
          JSON.stringify(db),
        );
      },
    });
  }

  fetch(req: Request): Promise<Response> {
    const config = loadConfig(envVars(this.env, new URL(req.url).origin));
    const ecpay = new EcpayClient(config);
    const billing = new BillingService(config, this.store, ecpay);
    return handle(req, { config, store: this.store, billing, ecpay });
  }
}

const stub = (env: Env) => env.ECPAY_POC.get(env.ECPAY_POC.idFromName('main'));

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return stub(env).fetch(req);
  },

  scheduled(_event: unknown, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      stub(env)
        .fetch('https://cron.internal/api/reconcile', { method: 'POST' })
        .then(async (r) => console.log(`[cron] reconcile ${r.status}: ${(await r.text()).slice(0, 500)}`)),
    );
  },
};
