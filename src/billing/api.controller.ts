import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { adminView, type AppDeps, createSubscription, simulatedCallback, stateView } from '../app-core.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { EcpayClient } from '../ecpay/ecpay.client.js';
import { BillingService } from './billing.service.js';
import { STORE, Store } from './store.js';

@Controller('api')
export class ApiController {
  private readonly deps: AppDeps;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(STORE) store: Store,
    private readonly billing: BillingService,
    ecpay: EcpayClient,
  ) {
    this.deps = { config, store, billing, ecpay };
  }

  @Get('state')
  state() {
    return stateView(this.deps);
  }

  @Get('admin')
  admin() {
    return adminView(this.deps);
  }

  @Post('subscriptions')
  create(@Body() body: { planId: string; email: string }) {
    return createSubscription(this.deps, body);
  }

  @Post('subscriptions/:tradeNo/reconcile')
  @HttpCode(200)
  reconcile(@Param('tradeNo') tradeNo: string) {
    return this.billing.reconcile(tradeNo);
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
  async simulate(@Body() body: { tradeNo: string; kind: 'first' | 'period'; success: boolean }, @Req() req: Request) {
    const { kind, payload } = simulatedCallback(this.deps, body);
    const res = await fetch(`http://127.0.0.1:${req.socket.localPort}/ecpay/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(payload),
    });
    return { httpStatus: res.status, response: await res.text(), sent: payload };
  }
}
