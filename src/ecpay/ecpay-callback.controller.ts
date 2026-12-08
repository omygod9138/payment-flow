import { Body, Controller, Header, HttpCode, Inject, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { type AppDeps, asStrings, processResultCallback, processServerCallback } from '../app-core.js';
import { BillingService } from '../billing/billing.service.js';
import { STORE, Store } from '../billing/store.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { EcpayClient } from './ecpay.client.js';

/**
 * Server-to-server callbacks from ECPay.
 * Must be public, use a domain name, and listen on port 80 or 443.
 * Reply with exactly "1|OK" and HTTP 200 (NestJS uses 201 for POST by default).
 */
@Controller('ecpay')
export class EcpayCallbackController {
  private readonly deps: AppDeps;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(STORE) store: Store,
    billing: BillingService,
    ecpay: EcpayClient,
  ) {
    this.deps = { config, store, billing, ecpay };
  }

  @Post('first')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  first(@Body() raw: unknown): string {
    processServerCallback(this.deps, 'first', asStrings(raw));
    return '1|OK';
  }

  @Post('period')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  period(@Body() raw: unknown): string {
    processServerCallback(this.deps, 'period', asStrings(raw));
    return '1|OK';
  }

  /** OrderResultURL: ECPay sends the customer's browser back here. Display only, never grants access. */
  @Post('result')
  result(@Body() raw: unknown, @Res() res: Response) {
    res.redirect(303, processResultCallback(this.deps, asStrings(raw)));
  }
}
