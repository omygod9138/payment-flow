import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLANS, validatePlan, type Plan } from '../src/plans.js';

const base: Plan = { id: 'x', name: 'x', amount: 100, periodType: 'M', frequency: 1, execTimes: 12, description: '' };

test('all shipped plans follow the ECPay rules', () => {
  for (const p of PLANS) assert.deepEqual(validatePlan(p), [], p.id);
});

test('rejects plans that break the ECPay rules', () => {
  assert.ok(validatePlan({ ...base, execTimes: 1 }).length);
  assert.ok(validatePlan({ ...base, frequency: 13 }).length);
  assert.ok(validatePlan({ ...base, periodType: 'D', frequency: 366 }).length);
  assert.ok(validatePlan({ ...base, periodType: 'Y', frequency: 2 }).length);
  assert.ok(validatePlan({ ...base, periodType: 'Y', execTimes: 100 }).length);
  assert.ok(validatePlan({ ...base, execTimes: 1000 }).length);
  assert.ok(validatePlan({ ...base, amount: 99.5 }).length);
});
