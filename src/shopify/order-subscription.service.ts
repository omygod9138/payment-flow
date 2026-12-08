import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { STORE, Store, type Subscription } from '../billing/store.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { newTradeNo } from '../ecpay/ecpay.client.js';
import { validatePlan, type Plan } from '../plans.js';
import {
  buildSnapshot,
  ecpayItemName,
  normalizeLines,
  validateShipping,
  wholeTwd,
  type PricedVariant,
} from './order-snapshot.js';
import { ShopifyClient } from './shopify.client.js';

/**
 * "Subscribe to this order": the cart's items repeat every period.
 * ECPay charges the same total each period. After each successful charge we
 * create a paid Shopify order, so the store fulfils it as usual.
 */
@Injectable()
export class OrderSubscriptionService {
  private readonly logger = new Logger(OrderSubscriptionService.name);
  private readonly syncing = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(STORE) private readonly store: Store,
    private readonly shopify: ShopifyClient,
  ) {}

  /** Step 1: the cart arrives from the Shopify theme. Saves a pending subscription without shipping details. */
  async startFromCart(input: { lines: unknown; currency?: string; shop?: string }): Promise<Subscription> {
    let lines;
    try {
      lines = normalizeLines(input.lines);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    if (input.currency && input.currency !== 'TWD') throw new BadRequestException('The cart currency must be TWD');

    let priced: PricedVariant[];
    let pricesVerified: boolean;
    if (this.shopify.configured) {
      priced = await this.shopify.priceVariants(lines.map((l) => l.variantId));
      pricesVerified = true;
    } else {
      // Demo mode: no Admin API token, so the browser's prices are used. Never in production.
      if (this.config.env === 'production') throw new BadRequestException('SHOPIFY_SHOP and SHOPIFY_ADMIN_TOKEN are required');
      try {
        priced = lines.map((l) => ({
          variantId: l.variantId,
          title: l.title || l.variantId,
          unitPrice: wholeTwd((l.price ?? NaN) / 100), // /cart.js prices are in the subunit
        }));
      } catch (err) {
        throw new BadRequestException((err as Error).message);
      }
      pricesVerified = false;
    }

    const { shippingFee, periodType, execTimes } = this.config.orderSubscription;
    let snapshot;
    try {
      snapshot = buildSnapshot(lines, priced, { shippingFee, periodType, pricesVerified, shop: input.shop || this.config.shopify.shop || undefined });
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    const plan = this.planFor({ tradeNo: '', order: snapshot, amount: snapshot.total, periodType, frequency: 1, execTimes } as Subscription);
    const errors = validatePlan(plan);
    if (errors.length) throw new BadRequestException(errors.join('; '));

    const sub: Subscription = {
      tradeNo: newTradeNo(),
      kind: 'order',
      planId: 'order',
      email: '',
      amount: snapshot.total,
      periodType,
      frequency: 1,
      execTimes,
      status: 'pending',
      createdAt: new Date().toISOString(),
      totalSuccessTimes: 0,
      consecutiveFailures: 0,
      order: snapshot,
    };
    this.store.insertSubscription(sub);
    return sub;
  }

  /** Step 2: our page collects shipping details, because Shopify Checkout does not run. */
  saveShipping(tradeNo: string, input: Record<string, unknown>): Subscription {
    const sub = this.requireOrderSub(tradeNo);
    if (sub.status !== 'pending') throw new BadRequestException(`Subscription is ${sub.status}, not pending`);
    let shipping;
    try {
      shipping = validateShipping(input);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    return this.store.updateSubscription(tradeNo, { email: shipping.email, order: { ...sub.order!, shipping } });
  }

  /** The recurring settings that ECPay gets for this order. */
  planFor(sub: Subscription): Plan {
    return {
      id: 'order',
      name: ecpayItemName(sub.order!),
      amount: sub.amount,
      periodType: sub.periodType,
      frequency: sub.frequency,
      execTimes: sub.execTimes,
      description: 'Subscribe to this order',
    };
  }

  getOrderSub(tradeNo: string): Subscription {
    return this.requireOrderSub(tradeNo);
  }

  /**
   * Creates one paid Shopify order for each successful charge that has none yet.
   * Safe to call again: a charge with shopifyOrderId is skipped. Calls for the same
   * subscription run one after another.
   */
  syncShopifyOrders(tradeNo: string): Promise<Array<{ key: string; order?: string; error?: string }>> {
    const previous = this.syncing.get(tradeNo) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.doSync(tradeNo));
    this.syncing.set(tradeNo, next);
    void next.finally(() => {
      if (this.syncing.get(tradeNo) === next) this.syncing.delete(tradeNo);
    }).catch(() => undefined);
    return next;
  }

  async syncAll() {
    const out: Record<string, unknown> = {};
    for (const sub of this.store.listSubscriptions()) {
      if (sub.kind !== 'order') continue;
      const missing = this.store.chargesFor(sub.tradeNo).some((c) => c.success && !c.shopifyOrderId);
      if (missing) out[sub.tradeNo] = await this.syncShopifyOrders(sub.tradeNo);
    }
    return out;
  }

  private async doSync(tradeNo: string) {
    const sub = this.store.getSubscription(tradeNo);
    if (!sub || sub.kind !== 'order' || !sub.order) return [];
    const results: Array<{ key: string; order?: string; error?: string }> = [];
    const successes = this.store.chargesFor(tradeNo).filter((c) => c.success);
    for (const [index, charge] of successes.entries()) {
      if (charge.shopifyOrderId) continue;
      if (charge.simulated && this.config.env === 'production') continue;
      try {
        let created;
        if (this.shopify.configured) {
          created = await this.shopify.createPaidOrder({
            tradeNo,
            chargeKey: charge.key,
            chargeNo: index + 1,
            snapshot: sub.order,
            gwsr: charge.gwsr,
            test: this.config.env !== 'production',
          });
        } else {
          created = { id: `demo-order-${tradeNo}-${index + 1}`, name: `#DEMO-${index + 1}` };
        }
        this.store.updateCharge(charge.key, { shopifyOrderId: created.id, shopifyOrderName: created.name, shopifyError: undefined });
        results.push({ key: charge.key, order: created.name });
      } catch (err) {
        const message = (err as Error).message;
        this.logger.error(`Shopify order for ${charge.key} failed: ${message}`);
        this.store.updateCharge(charge.key, { shopifyError: message.slice(0, 500) });
        results.push({ key: charge.key, error: message });
      }
    }
    return results;
  }

  private requireOrderSub(tradeNo: string): Subscription {
    const sub = this.store.getSubscription(tradeNo);
    if (!sub || sub.kind !== 'order' || !sub.order) throw new NotFoundException('Unknown order subscription');
    return sub;
  }
}
