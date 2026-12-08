import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '../config.js';
import type { Plan } from '../plans.js';
import { checkMacValue, isValidMac } from './check-mac-value.js';

/** yyyy/MM/dd HH:mm:ss in Asia/Taipei, as MerchantTradeDate needs. */
export function taipeiNow(date = new Date()): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Unique, alphanumeric, 20 characters max. */
export function newTradeNo(): string {
  const time = Date.now().toString(36).toUpperCase(); // 8-9 chars
  const rand = randomBytes(6).toString('hex').toUpperCase().slice(0, 10);
  return `SUB${time}${rand}`.slice(0, 20);
}

/** ECPay answers some APIs with JSON and some with a query string. */
export function parseEcpayResponse(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed) as Record<string, unknown>;
  return Object.fromEntries(new URLSearchParams(trimmed));
}

export interface PeriodInfo {
  raw: Record<string, unknown>;
  rtnCode: string;
  execStatus?: string; // 0 terminated, 1 running, 2 completed, 3 paused
  totalSuccessTimes: number;
  card4no?: string;
  tradeNo?: string;
  execLog: Array<{ rtnCode: string; amount: number; gwsr: string; processDate: string; tradeNo?: string }>;
}

@Injectable()
export class EcpayClient {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  sign(params: Record<string, string>): string {
    return checkMacValue(params, this.config.hashKey, this.config.hashIV);
  }

  verify(body: Record<string, string>): boolean {
    return isValidMac(body, this.config.hashKey, this.config.hashIV);
  }

  /** Signed form fields for AioCheckOut/V5 with recurring settings. */
  buildCheckout(
    tradeNo: string,
    plan: Plan,
    backPath = `/?tradeNo=${tradeNo}`,
  ): { action: string; fields: Record<string, string> } {
    const base = this.config.appUrl;
    const fields: Record<string, string> = {
      MerchantID: this.config.merchantId,
      MerchantTradeNo: tradeNo,
      MerchantTradeDate: taipeiNow(),
      PaymentType: 'aio',
      TotalAmount: String(plan.amount), // must equal PeriodAmount
      TradeDesc: 'Subscription',
      ItemName: plan.name,
      ChoosePayment: 'Credit',
      EncryptType: '1',
      PeriodAmount: String(plan.amount),
      PeriodType: plan.periodType,
      Frequency: String(plan.frequency),
      ExecTimes: String(plan.execTimes),
      ReturnURL: `${base}/ecpay/first`,
      PeriodReturnURL: `${base}/ecpay/period`,
      OrderResultURL: `${base}/ecpay/result`,
      ClientBackURL: `${base}${backPath}`,
      NeedExtraPaidInfo: 'Y',
      CustomField1: plan.id,
    };
    fields.CheckMacValue = this.sign(fields);
    return { action: this.config.endpoints.checkout, fields };
  }

  private async post(url: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const body = { ...params, CheckMacValue: this.sign(params) };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`ECPay HTTP ${res.status}: ${text.slice(0, 200)}`);
    return parseEcpayResponse(text);
  }

  /** https://developers.ecpay.com.tw/2892/ (read only, never charges). */
  async queryPeriodInfo(tradeNo: string): Promise<PeriodInfo> {
    const raw = await this.post(this.config.endpoints.query, {
      MerchantID: this.config.merchantId,
      MerchantTradeNo: tradeNo,
      TimeStamp: String(Math.floor(Date.now() / 1000)), // valid for about 3 minutes
    });
    return toPeriodInfo(raw);
  }

  /** https://developers.ecpay.com.tw/2900/ Action=Cancel is permanent. */
  async cancel(tradeNo: string): Promise<{ rtnCode: string; rtnMsg: string; raw: Record<string, unknown> }> {
    const raw = await this.post(this.config.endpoints.action, {
      MerchantID: this.config.merchantId,
      MerchantTradeNo: tradeNo,
      Action: 'Cancel',
      TimeStamp: String(Math.floor(Date.now() / 1000)),
    });
    if (typeof raw.CheckMacValue === 'string') {
      const asStrings = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, String(v ?? '')]));
      if (!this.verify(asStrings)) throw new Error('ECPay cancel response has an invalid CheckMacValue');
    }
    return { rtnCode: String(raw.RtnCode ?? ''), rtnMsg: String(raw.RtnMsg ?? ''), raw };
  }
}

export function toPeriodInfo(raw: Record<string, unknown>): PeriodInfo {
  const log = Array.isArray(raw.ExecLog) ? (raw.ExecLog as Array<Record<string, unknown>>) : [];
  return {
    raw,
    rtnCode: String(raw.RtnCode ?? ''),
    execStatus: raw.ExecStatus === undefined ? undefined : String(raw.ExecStatus),
    totalSuccessTimes: Number(raw.TotalSuccessTimes ?? 0),
    card4no: raw.card4no ? String(raw.card4no) : undefined,
    tradeNo: raw.TradeNo ? String(raw.TradeNo) : undefined,
    execLog: log.map((e) => ({
      rtnCode: String(e.RtnCode ?? ''),
      amount: Number(e.amount ?? 0),
      gwsr: String(e.gwsr ?? ''),
      processDate: String(e.process_date ?? ''),
      tradeNo: e.TradeNo ? String(e.TradeNo) : undefined,
    })),
  };
}
