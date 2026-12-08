import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { EcpayClient, taipeiNow } from '../ecpay/ecpay.client.js';
import { PLANS } from '../plans.js';
import { OrderSubscriptionService } from '../shopify/order-subscription.service.js';
import { BillingService } from './billing.service.js';
import { STORE, Store } from './store.js';

@Controller('api')
export class ApiController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(STORE) private readonly store: Store,
    private readonly billing: BillingService,
    private readonly ecpay: EcpayClient,
    private readonly orders: OrderSubscriptionService,
  ) {}

  @Get('state')
  state() {
    return {
      env: this.config.env,
      merchantId: this.config.merchantId,
      appUrl: this.config.appUrl,
      callbacksReachable: !/localhost|127\.0\.0\.1|^http:\/\/\d/.test(this.config.appUrl),
      devTools: this.config.devTools,
      shopify: { shop: this.config.shopify.shop, configured: Boolean(this.config.shopify.shop && this.config.shopify.adminToken) },
      plans: PLANS,
      subscriptions: this.store.listSubscriptions().map((s) => ({
        ...s,
        hasAccess: this.billing.hasAccess(s),
        charges: this.store.chargesFor(s.tradeNo),
      })),
      callbackLog: this.store.callbackLog().slice(0, 30),
    };
  }

  @Post('subscriptions')
  create(@Body() body: { planId: string; email: string }) {
    const sub = this.billing.createSubscription(body?.planId, body?.email);
    return { tradeNo: sub.tradeNo, checkoutUrl: `/checkout/${sub.tradeNo}` };
  }

  @Post('subscriptions/:tradeNo/reconcile')
  @HttpCode(200)
  async reconcile(@Param('tradeNo') tradeNo: string) {
    const result = await this.billing.reconcile(tradeNo);
    if (result.sub.kind !== 'order') return result;
    const shopifyOrders = await this.orders.syncShopifyOrders(tradeNo);
    return { ...result, shopifyOrders };
  }

  /** Retries Shopify orders for paid charges that have none. */
  @Post('subscriptions/:tradeNo/shopify-sync')
  @HttpCode(200)
  shopifySync(@Param('tradeNo') tradeNo: string) {
    this.orders.getOrderSub(tradeNo);
    return this.orders.syncShopifyOrders(tradeNo);
  }

  @Post('subscriptions/:tradeNo/cancel')
  @HttpCode(200)
  cancel(@Param('tradeNo') tradeNo: string) {
    return this.billing.cancel(tradeNo);
  }

  @Post('reconcile')
  @HttpCode(200)
  reconcileAll() {
    return this.billing.reconcileAll();
  }

  /**
   * Dev only: send a correctly signed fake ECPay callback to our own endpoint.
   * Use it when ECPay cannot reach APP_URL (for example on localhost).
   */
  @Post('dev/simulate')
  @HttpCode(200)
  async simulate(
    @Body() body: { tradeNo: string; kind: 'first' | 'period'; success: boolean },
    @Req() req: Request,
  ) {
    if (!this.config.devTools) throw new ForbiddenException('Dev tools are off');
    const sub = this.store.getSubscription(body.tradeNo);
    if (!sub) throw new ForbiddenException('Unknown subscription');
    const ok = body.success !== false;
    const now = taipeiNow();
    const gwsr = String(Math.floor(Math.random() * 1e8));
    const common = {
      MerchantID: this.config.merchantId,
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
      body.kind === 'first'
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
    payload.CheckMacValue = this.ecpay.sign(payload);
    const res = await fetch(`http://127.0.0.1:${req.socket.localPort}/ecpay/${body.kind === 'first' ? 'first' : 'period'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(payload),
    });
    return { httpStatus: res.status, response: await res.text(), sent: payload };
  }
}
