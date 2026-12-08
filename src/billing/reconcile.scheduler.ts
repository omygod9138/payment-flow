import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { OrderSubscriptionService } from '../shopify/order-subscription.service.js';
import { BillingService } from './billing.service.js';

/** Daily reconciliation with the query API. It never charges a card. */
@Injectable()
export class ReconcileScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ReconcileScheduler.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly billing: BillingService,
    private readonly orders: OrderSubscriptionService,
  ) {}

  onApplicationBootstrap() {
    if (this.config.reconcileIntervalMs <= 0) return;
    this.timer = setInterval(() => void this.run(), this.config.reconcileIntervalMs);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async run() {
    const results = await this.billing.reconcileAll();
    this.logger.log(`Reconciled ${results.length} subscriptions, ${results.filter((r) => !r.ok).length} errors`);
    // Retry Shopify orders for paid charges that have none (lost callback or Shopify error).
    await this.orders.syncAll();
    return results;
  }
}
