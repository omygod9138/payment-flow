import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ApiController } from './billing/api.controller.js';
import { BillingService } from './billing/billing.service.js';
import { ReconcileScheduler } from './billing/reconcile.scheduler.js';
import { STORE, Store } from './billing/store.js';
import { filePersistence } from './billing/store-file.js';
import { APP_CONFIG, loadConfig, type AppConfig } from './config.js';
import { EcpayCallbackController } from './ecpay/ecpay-callback.controller.js';
import { EcpayClient } from './ecpay/ecpay.client.js';
import { HttpErrorFilter } from './http-error.filter.js';
import { PagesController } from './web/pages.controller.js';

@Module({
  controllers: [PagesController, ApiController, EcpayCallbackController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    { provide: STORE, useFactory: (c: AppConfig) => new Store(filePersistence(c.dataFile)), inject: [APP_CONFIG] },
    { provide: EcpayClient, useFactory: (c: AppConfig) => new EcpayClient(c), inject: [APP_CONFIG] },
    {
      provide: BillingService,
      useFactory: (c: AppConfig, s: Store, e: EcpayClient) => new BillingService(c, s, e),
      inject: [APP_CONFIG, STORE, EcpayClient],
    },
    { provide: APP_FILTER, useClass: HttpErrorFilter },
    ReconcileScheduler,
  ],
})
export class AppModule {}
