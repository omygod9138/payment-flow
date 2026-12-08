import { BadRequestException, Body, Controller, Header, HttpCode, Inject, Logger, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { BillingService } from '../billing/billing.service.js';
import { STORE, Store } from '../billing/store.js';
import { OrderSubscriptionService } from '../shopify/order-subscription.service.js';
import { EcpayClient } from './ecpay.client.js';

function asStrings(body: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((body ?? {}) as Record<string, unknown>)) out[k] = String(v ?? '');
  return out;
}

/**
 * Server-to-server callbacks from ECPay.
 * Must be public, use a domain name, and listen on port 80 or 443.
 * Reply with exactly "1|OK" and HTTP 200 (NestJS uses 201 for POST by default).
 */
@Controller('ecpay')
export class EcpayCallbackController {
  private readonly logger = new Logger(EcpayCallbackController.name);

  constructor(
    private readonly ecpay: EcpayClient,
    private readonly billing: BillingService,
    @Inject(STORE) private readonly store: Store,
    private readonly orders: OrderSubscriptionService,
  ) {}

  @Post('first')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  first(@Body() raw: unknown): Promise<string> {
    return this.handle('first', asStrings(raw), (b) => this.billing.handleFirstResult(b));
  }

  @Post('period')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  period(@Body() raw: unknown): Promise<string> {
    return this.handle('period', asStrings(raw), (b) => this.billing.handlePeriodResult(b));
  }

  /** OrderResultURL: ECPay sends the customer's browser back here. Display only, never grants access. */
  @Post('result')
  result(@Body() raw: unknown, @Res() res: Response) {
    const body = asStrings(raw);
    const valid = this.ecpay.verify(body);
    this.store.logCallback({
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
    const sub = valid ? this.store.getSubscription(body.MerchantTradeNo ?? '') : undefined;
    if (sub?.kind === 'order') return res.redirect(303, `/subscribe-order/${encodeURIComponent(sub.tradeNo)}?${params}`);
    res.redirect(303, `/?${params}`);
  }

  private async handle(route: string, body: Record<string, string>, fn: (b: Record<string, string>) => string): Promise<string> {
    if (!this.ecpay.verify(body)) {
      this.store.logCallback({ at: new Date().toISOString(), route, outcome: 'rejected: invalid CheckMacValue', body });
      throw new BadRequestException('Invalid CheckMacValue');
    }
    const outcome = fn(body);
    this.logger.log(`${route} ${body.MerchantTradeNo}: ${outcome}`);
    this.store.logCallback({ at: new Date().toISOString(), route, outcome, body });
    // "Subscribe to this order": a paid charge becomes a Shopify order. A Shopify error
    // must not make ECPay resend the callback: the charge is saved and the order is retried later.
    if (this.store.getSubscription(body.MerchantTradeNo ?? '')?.kind === 'order') {
      await this.orders.syncShopifyOrders(body.MerchantTradeNo).catch((err: Error) =>
        this.logger.error(`Shopify sync for ${body.MerchantTradeNo} failed: ${err.message}`),
      );
    }
    return '1|OK';
  }
}
