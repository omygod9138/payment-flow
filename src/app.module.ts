import { Module } from '@nestjs/common';
import { ApiController } from './billing/api.controller.js';
import { BillingService } from './billing/billing.service.js';
import { ReconcileScheduler } from './billing/reconcile.scheduler.js';
import { STORE, Store } from './billing/store.js';
import { APP_CONFIG, loadConfig, type AppConfig } from './config.js';
import { EcpayCallbackController } from './ecpay/ecpay-callback.controller.js';
import { EcpayClient } from './ecpay/ecpay.client.js';
import { OrderSubscriptionService } from './shopify/order-subscription.service.js';
import { ShopifyClient } from './shopify/shopify.client.js';
import { ShopifyController } from './shopify/shopify.controller.js';
import { PagesController } from './web/pages.controller.js';

@Module({
  controllers: [PagesController, ApiController, EcpayCallbackController, ShopifyController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    { provide: STORE, useFactory: (c: AppConfig) => new Store(c.dataFile), inject: [APP_CONFIG] },
    EcpayClient,
    BillingService,
    ShopifyClient,
    OrderSubscriptionService,
    ReconcileScheduler,
  ],
})
export class AppModule {}
