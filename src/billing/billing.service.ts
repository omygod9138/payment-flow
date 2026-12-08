import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { EcpayClient, newTradeNo } from '../ecpay/ecpay.client.js';
import { findPlan, validatePlan } from '../plans.js';
import { ecpayItemName } from '../shopify/order-snapshot.js';
import { STORE, Store, type Subscription } from './store.js';

const ECPAY_MAX_FAILURES = 6;
const CANCEL_OK_CODES = new Set(['1', '90100149']); // 90100149: order is already disabled

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(STORE) private readonly store: Store,
    private readonly ecpay: EcpayClient,
  ) {}

  /** Step 1 of the flow: save a pending subscription. */
  createSubscription(planId: string, email: string): Subscription {
    const plan = findPlan(planId);
    if (!plan) throw new BadRequestException('Unknown plan');
    const errors = validatePlan(plan);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? '')) throw new BadRequestException('A valid email is required');

    const sub: Subscription = {
      tradeNo: newTradeNo(),
      planId: plan.id,
      email,
      amount: plan.amount,
      periodType: plan.periodType,
      frequency: plan.frequency,
      execTimes: plan.execTimes,
      status: 'pending',
      createdAt: new Date().toISOString(),
      totalSuccessTimes: 0,
      consecutiveFailures: 0,
    };
    this.store.insertSubscription(sub);
    return sub;
  }

  /** Step 2: the signed form that the browser auto-submits to ECPay. */
  checkoutForm(tradeNo: string) {
    const sub = this.requireSub(tradeNo);
    if (sub.status !== 'pending') throw new BadRequestException(`Subscription is ${sub.status}, not pending`);
    if (sub.kind === 'order') {
      if (!sub.order?.shipping) throw new BadRequestException('Shipping details are missing');
      return this.ecpay.buildCheckout(sub.tradeNo, {
        id: 'order',
        name: ecpayItemName(sub.order),
        amount: sub.amount,
        periodType: sub.periodType,
        frequency: sub.frequency,
        execTimes: sub.execTimes,
        description: 'Subscribe to this order',
      }, `/subscribe-order/${sub.tradeNo}`);
    }
    const plan = findPlan(sub.planId);
    if (!plan) throw new BadRequestException('Plan no longer exists');
    return this.ecpay.buildCheckout(sub.tradeNo, plan);
  }

  hasAccess(sub: Subscription): boolean {
    return sub.status === 'active';
  }

  /** ReturnURL: result of the first charge. The caller has already verified CheckMacValue. */
  handleFirstResult(body: Record<string, string>): string {
    const sub = this.store.getSubscription(body.MerchantTradeNo);
    if (!sub) return 'ignored: unknown MerchantTradeNo';
    if (this.rejectSimulated(body)) return 'ignored: SimulatePaid=1 in production';

    const success = body.RtnCode === '1';
    const amount = Number(body.TradeAmt ?? body.Amount ?? 0);
    if (success && amount !== sub.amount) {
      this.logger.warn(`Amount mismatch for ${sub.tradeNo}: got ${amount}, expected ${sub.amount}`);
      return 'ignored: amount mismatch';
    }

    const inserted = this.store.insertCharge({
      key: `first:${sub.tradeNo}`,
      tradeNo: sub.tradeNo,
      source: 'first',
      success,
      rtnCode: body.RtnCode,
      rtnMsg: body.RtnMsg ?? '',
      amount,
      gwsr: body.gwsr || body.Gwsr || undefined,
      processDate: body.PaymentDate || body.ProcessDate,
      simulated: body.SimulatePaid === '1',
      receivedAt: new Date().toISOString(),
    });
    if (!inserted) return 'duplicate: already processed';

    if (success) {
      this.store.updateSubscription(sub.tradeNo, {
        status: 'active',
        activatedAt: new Date().toISOString(),
        ecpayTradeNo: body.TradeNo,
        card4no: body.card4no || sub.card4no,
        totalSuccessTimes: Math.max(sub.totalSuccessTimes, 1),
        consecutiveFailures: 0,
        lastRtnMsg: body.RtnMsg,
      });
      return 'activated';
    }
    // No schedule starts when the first charge fails. The customer needs a new order.
    this.store.updateSubscription(sub.tradeNo, { status: 'first_failed', lastRtnMsg: body.RtnMsg });
    return 'first charge failed';
  }

  /** PeriodReturnURL: result of the 2nd charge onward. */
  handlePeriodResult(body: Record<string, string>): string {
    const sub = this.store.getSubscription(body.MerchantTradeNo);
    if (!sub) return 'ignored: unknown MerchantTradeNo';
    if (this.rejectSimulated(body)) return 'ignored: SimulatePaid=1 in production';
    if (sub.status === 'cancelled') {
      // Still record it below for the audit trail, but never turn access back on.
      this.logger.warn(`Period result for cancelled subscription ${sub.tradeNo}`);
    }

    const success = body.RtnCode === '1';
    const amount = Number(body.Amount ?? 0);
    const gwsr = body.gwsr || body.Gwsr || '';
    if (success && amount !== sub.amount) {
      this.logger.warn(`Amount mismatch for ${sub.tradeNo}: got ${amount}, expected ${sub.amount}`);
      return 'ignored: amount mismatch';
    }
    const key = success && gwsr
      ? `gwsr:${sub.tradeNo}:${gwsr}`
      : `period:${sub.tradeNo}:${body.ProcessDate ?? ''}:${body.RtnCode}:${gwsr}:${body.TotalSuccessTimes ?? ''}`;

    const inserted = this.store.insertCharge({
      key,
      tradeNo: sub.tradeNo,
      source: 'period',
      success,
      rtnCode: body.RtnCode,
      rtnMsg: body.RtnMsg ?? '',
      amount,
      gwsr: gwsr || undefined,
      processDate: body.ProcessDate,
      simulated: body.SimulatePaid === '1',
      receivedAt: new Date().toISOString(),
    });
    if (!inserted) return 'duplicate: already processed';
    if (sub.status === 'cancelled') return 'recorded: subscription is cancelled';

    if (success) {
      const total = Math.max(sub.totalSuccessTimes + 1, Number(body.TotalSuccessTimes ?? 0));
      this.store.updateSubscription(sub.tradeNo, {
        status: total >= sub.execTimes ? 'completed' : 'active',
        totalSuccessTimes: total,
        consecutiveFailures: 0,
        lastRtnMsg: body.RtnMsg,
      });
      return total >= sub.execTimes ? 'charged: schedule completed' : 'charged';
    }

    const failures = sub.consecutiveFailures + 1;
    this.store.updateSubscription(sub.tradeNo, {
      status: failures >= ECPAY_MAX_FAILURES ? 'stopped' : 'past_due',
      consecutiveFailures: failures,
      lastRtnMsg: body.RtnMsg,
    });
    return failures >= ECPAY_MAX_FAILURES ? 'charge failed: ECPay stops the schedule' : 'charge failed: past due';
  }

  /**
   * Reconciliation with QueryCreditCardPeriodInfo. It does not charge.
   * It fills in charges that a lost callback missed and syncs the schedule status.
   */
  async reconcile(tradeNo: string) {
    const sub = this.requireSub(tradeNo);
    const info = await this.ecpay.queryPeriodInfo(tradeNo);
    const now = new Date().toISOString();
    if (info.rtnCode !== '1') {
      this.store.updateSubscription(tradeNo, { lastReconciledAt: now });
      return { sub: this.requireSub(tradeNo), info, added: 0, note: 'ECPay has no successful order for this trade number yet' };
    }

    let added = 0;
    info.execLog.forEach((entry, index) => {
      if (entry.rtnCode !== '1' || !entry.gwsr) return;
      if (this.store.findChargeByGwsr(tradeNo, entry.gwsr)) return;
      if (index === 0 && this.store.hasCharge(`first:${tradeNo}`)) return; // first callback had no gwsr
      const inserted = this.store.insertCharge({
        key: `gwsr:${tradeNo}:${entry.gwsr}`,
        tradeNo,
        source: 'reconcile',
        success: true,
        rtnCode: entry.rtnCode,
        rtnMsg: 'Found by reconciliation',
        amount: entry.amount,
        gwsr: entry.gwsr,
        processDate: entry.processDate,
        simulated: false,
        receivedAt: now,
      });
      if (inserted) added++;
    });

    const patch: Partial<Subscription> = {
      lastReconciledAt: now,
      totalSuccessTimes: Math.max(sub.totalSuccessTimes, info.totalSuccessTimes),
      card4no: info.card4no ?? sub.card4no,
      ecpayTradeNo: info.tradeNo ?? sub.ecpayTradeNo,
    };
    if (sub.status !== 'cancelled') {
      if (info.execStatus === '0') patch.status = 'stopped';
      else if (info.execStatus === '2') patch.status = 'completed';
      else if (info.execStatus === '3') patch.status = 'past_due';
      else if (info.execStatus === '1' && sub.status === 'pending' && info.totalSuccessTimes >= 1) {
        patch.status = 'active';
        patch.activatedAt = now;
      }
    }
    const updated = this.store.updateSubscription(tradeNo, patch);
    return { sub: updated, info, added };
  }

  async reconcileAll() {
    const targets = this.store
      .listSubscriptions()
      .filter((s) => ['pending', 'active', 'past_due'].includes(s.status));
    const results: Array<{ tradeNo: string; ok: boolean; status?: string; added?: number; error?: string }> = [];
    for (const s of targets) {
      try {
        const r = await this.reconcile(s.tradeNo);
        results.push({ tradeNo: s.tradeNo, ok: true, status: r.sub.status, added: r.added });
      } catch (err) {
        results.push({ tradeNo: s.tradeNo, ok: false, error: (err as Error).message });
      }
    }
    return results;
  }

  /** CreditCardPeriodAction Action=Cancel. Permanent: a new subscription needs a new order. */
  async cancel(tradeNo: string) {
    const sub = this.requireSub(tradeNo);
    if (sub.status === 'cancelled') return { sub, rtnCode: '1', rtnMsg: 'Already cancelled' };
    const result = await this.ecpay.cancel(tradeNo);
    if (!CANCEL_OK_CODES.has(result.rtnCode)) {
      throw new BadRequestException(`ECPay refused the cancel: ${result.rtnCode} ${result.rtnMsg}`);
    }
    const updated = this.store.updateSubscription(tradeNo, {
      status: 'cancelled',
      cancelledAt: new Date().toISOString(),
      lastRtnMsg: result.rtnMsg,
    });
    return { sub: updated, ...result };
  }

  private rejectSimulated(body: Record<string, string>): boolean {
    return this.config.env === 'production' && body.SimulatePaid === '1';
  }

  private requireSub(tradeNo: string): Subscription {
    const sub = this.store.getSubscription(tradeNo);
    if (!sub) throw new NotFoundException('Unknown subscription');
    return sub;
  }
}
