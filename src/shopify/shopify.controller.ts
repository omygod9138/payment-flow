import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { STORE, Store } from '../billing/store.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { OrderSubscriptionService } from './order-subscription.service.js';
import { demoCartPage, detailsPage, statusPage } from './pages.js';

const html = (res: Response, status: number, body: string) =>
  res.status(status).type('html').setHeader('Cache-Control', 'no-store').send(body);

@Controller()
export class ShopifyController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(STORE) private readonly store: Store,
    private readonly orders: OrderSubscriptionService,
  ) {}

  /**
   * Step 1: the theme snippet posts the cart here (a top-level form POST, so no CORS).
   * Body: lines (JSON), currency, shop.
   */
  @Post('shopify/subscribe')
  async subscribe(@Body() body: Record<string, string>, @Req() req: Request, @Res() res: Response) {
    const allowed = this.config.shopify.storefrontOrigins;
    const origin = req.get('origin');
    if (allowed.length && origin && origin !== this.config.appUrl && !allowed.includes(origin)) {
      throw new ForbiddenException('Unknown storefront');
    }
    let lines: unknown;
    try {
      lines = JSON.parse(body?.lines ?? '');
    } catch {
      throw new BadRequestException('lines must be JSON');
    }
    const sub = await this.orders.startFromCart({ lines, currency: body?.currency, shop: body?.shop });
    res.redirect(303, `/subscribe-order/${sub.tradeNo}`);
  }

  @Get('subscribe-order/:tradeNo')
  show(@Param('tradeNo') tradeNo: string, @Query() query: Record<string, string>, @Res() res: Response) {
    const sub = this.orders.getOrderSub(tradeNo);
    if (sub.status === 'pending' && !sub.order?.shipping) return html(res, 200, detailsPage(sub));
    return html(res, 200, statusPage(sub, this.store.chargesFor(tradeNo), query));
  }

  /** Step 2: shipping details, then the signed ECPay form at /checkout/:tradeNo. */
  @Post('subscribe-order/:tradeNo')
  details(@Param('tradeNo') tradeNo: string, @Body() body: Record<string, string>, @Res() res: Response) {
    try {
      this.orders.saveShipping(tradeNo, body ?? {});
    } catch (err) {
      if (err instanceof NotFoundException || !(err instanceof HttpException)) throw err;
      return html(res, 400, detailsPage(this.orders.getOrderSub(tradeNo), err.message, body ?? {}));
    }
    res.redirect(303, `/checkout/${tradeNo}`);
  }

  /** Stage only: a stand-in Shopify cart that runs the real theme snippet. */
  @Get('shopify-demo')
  @Header('Content-Type', 'text/html; charset=utf-8')
  demo(): string {
    if (!this.config.devTools) throw new NotFoundException();
    return demoCartPage(this.config.appUrl);
  }
}
