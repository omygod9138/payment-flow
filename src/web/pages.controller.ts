import { Controller, Get, Header, Param } from '@nestjs/common';
import { BillingService } from '../billing/billing.service.js';
import { ADMIN_PAGE } from './admin-page.js';
import { checkoutPage } from './checkout-page.js';
import { DEMO_PAGE } from './demo-page.js';

@Controller()
export class PagesController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  demo(): string {
    return DEMO_PAGE;
  }

  @Get('admin')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  admin(): string {
    return ADMIN_PAGE;
  }

  @Get('checkout/:tradeNo')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  checkout(@Param('tradeNo') tradeNo: string): string {
    const { action, fields } = this.billing.checkoutForm(tradeNo);
    return checkoutPage(action, fields);
  }
}
