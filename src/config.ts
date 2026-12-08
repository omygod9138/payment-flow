export type EcpayEnv = 'stage' | 'production';

// Public test credentials from https://developers.ecpay.com.tw/64471/
const STAGE_DEFAULTS = {
  merchantId: '3002607',
  hashKey: 'pwFHCqoQZGmho4w6',
  hashIV: 'EkRm7iFT261dpevs',
};

const ENDPOINTS: Record<EcpayEnv, { checkout: string; query: string; action: string }> = {
  stage: {
    checkout: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5',
    query: 'https://payment-stage.ecpay.com.tw/Cashier/QueryCreditCardPeriodInfo',
    action: 'https://payment-stage.ecpay.com.tw/Cashier/CreditCardPeriodAction',
  },
  production: {
    checkout: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
    query: 'https://payment.ecpay.com.tw/Cashier/QueryCreditCardPeriodInfo',
    action: 'https://payment.ecpay.com.tw/Cashier/CreditCardPeriodAction',
  },
};

export interface AppConfig {
  env: EcpayEnv;
  merchantId: string;
  hashKey: string;
  hashIV: string;
  endpoints: { checkout: string; query: string; action: string };
  /** Public base URL. ECPay sends server callbacks here. */
  appUrl: string;
  port: number;
  dataFile: string;
  /** Simulate buttons and the /api/dev routes. Always off in production. */
  devTools: boolean;
  /** 0 turns the scheduled reconciliation off. */
  reconcileIntervalMs: number;
}

export type EnvVars = Record<string, string | undefined>;

export function loadConfig(env: EnvVars = process.env): AppConfig {
  const ecpayEnv: EcpayEnv = env.ECPAY_ENV === 'production' ? 'production' : 'stage';
  const pick = (name: string, fallback: string) => {
    const value = env[name];
    if (value) return value;
    if (ecpayEnv === 'production') throw new Error(`${name} is required when ECPAY_ENV=production`);
    return fallback;
  };
  const port = Number(env.PORT ?? 3000);
  return {
    env: ecpayEnv,
    merchantId: pick('ECPAY_MERCHANT_ID', STAGE_DEFAULTS.merchantId),
    hashKey: pick('ECPAY_HASH_KEY', STAGE_DEFAULTS.hashKey),
    hashIV: pick('ECPAY_HASH_IV', STAGE_DEFAULTS.hashIV),
    endpoints: ENDPOINTS[ecpayEnv],
    appUrl: (env.APP_URL ?? `http://localhost:${port}`).replace(/\/+$/, ''),
    port,
    dataFile: env.DATA_FILE ?? 'data/db.json',
    devTools: ecpayEnv !== 'production' && env.DEV_TOOLS !== '0',
    reconcileIntervalMs: Number(env.RECONCILE_INTERVAL_MS ?? 24 * 60 * 60 * 1000),
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
