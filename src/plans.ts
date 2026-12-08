export type PeriodType = 'D' | 'M' | 'Y';

export interface Plan {
  id: string;
  name: string;
  /** Whole TWD. ECPay charges the same amount each period. */
  amount: number;
  periodType: PeriodType;
  frequency: number;
  execTimes: number;
  description: string;
}

export const PLANS: Plan[] = [
  {
    id: 'daily-demo',
    name: 'Daily demo plan',
    amount: 30,
    periodType: 'D',
    frequency: 1,
    execTimes: 5,
    description: 'TWD 30 per day, 5 charges. Use it to see PeriodReturnURL calls on the stage server.',
  },
  {
    id: 'monthly',
    name: 'Monthly plan',
    amount: 299,
    periodType: 'M',
    frequency: 1,
    execTimes: 999,
    description: 'TWD 299 per month until cancelled.',
  },
  {
    id: 'yearly',
    name: 'Yearly plan',
    amount: 2990,
    periodType: 'Y',
    frequency: 1,
    execTimes: 99,
    description: 'TWD 2,990 per year until cancelled.',
  },
];

/** Rules from https://developers.ecpay.com.tw/2868/ */
export function validatePlan(plan: Plan): string[] {
  const errors: string[] = [];
  const int = (n: number) => Number.isInteger(n);
  if (!int(plan.amount) || plan.amount <= 0) errors.push('amount must be a positive whole TWD amount');
  if (!int(plan.frequency) || !int(plan.execTimes)) errors.push('frequency and execTimes must be integers');
  if (plan.execTimes < 2) errors.push('execTimes must be at least 2');
  const limits: Record<PeriodType, { freq: [number, number]; exec: number }> = {
    D: { freq: [1, 365], exec: 999 },
    M: { freq: [1, 12], exec: 999 },
    Y: { freq: [1, 1], exec: 99 },
  };
  const limit = limits[plan.periodType];
  if (!limit) {
    errors.push('periodType must be D, M or Y');
    return errors;
  }
  if (plan.frequency < limit.freq[0] || plan.frequency > limit.freq[1]) {
    errors.push(`frequency for ${plan.periodType} must be ${limit.freq[0]}-${limit.freq[1]}`);
  }
  if (plan.execTimes > limit.exec) errors.push(`execTimes for ${plan.periodType} must be at most ${limit.exec}`);
  return errors;
}

export function findPlan(id: string): Plan | undefined {
  return PLANS.find((p) => p.id === id);
}
