import type { PeriodType } from './plans.js';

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
  /** "Subscribe to this order" from the Shopify cart. */
  shopify: {
    /** xxx.myshopify.com. Empty: demo mode, no Admin API calls, prices come from the cart. */
    shop: string;
    /** Admin API access token with read_products and write_orders. */
    adminToken: string;
    apiVersion: string;
    /** Storefront origin allowed to post carts to us, for example https://shop.example.com. */
    storefrontOrigins: string[];
  };
  orderSubscription: {
    /** Whole TWD added to each charge. Shopify Checkout does not run, so its shipping rates do not apply. */
    shippingFee: number;
    /** M (monthly, the spec). D is for stage tests: it runs the 2nd charge the next day. */
    periodType: PeriodType;
    execTimes: number;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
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
    shopify: {
      shop: (env.SHOPIFY_SHOP ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, ''),
      adminToken: env.SHOPIFY_ADMIN_TOKEN ?? '',
      apiVersion: env.SHOPIFY_API_VERSION ?? '2026-10',
      storefrontOrigins: (env.SHOPIFY_STOREFRONT_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    },
    orderSubscription: {
      shippingFee: Number(env.ORDER_SHIPPING_FEE ?? 0),
      periodType: env.ORDER_PERIOD_TYPE === 'D' ? 'D' : 'M',
      execTimes: Number(env.ORDER_EXEC_TIMES ?? 999),
    },
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
