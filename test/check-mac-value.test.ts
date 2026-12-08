import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMacValue, isValidMac } from '../src/ecpay/check-mac-value.js';

// Worked example from https://developers.ecpay.com.tw/2902/
const params = {
  TradeDesc: '促銷方案',
  PaymentType: 'aio',
  MerchantTradeDate: '2023/03/12 15:30:23',
  MerchantTradeNo: 'ecpay20230312153023',
  MerchantID: '3002607',
  ReturnURL: 'https://www.ecpay.com.tw/receive.php',
  ItemName: 'Apple iphone 15',
  TotalAmount: '30000',
  ChoosePayment: 'ALL',
  EncryptType: '1',
};
const KEY = 'pwFHCqoQZGmho4w6';
const IV = 'EkRm7iFT261dpevs';

test('matches the ECPay published example', () => {
  assert.equal(checkMacValue(params, KEY, IV), '6C51C9E6888DE861FD62FB1DD17029FC742634498FD813DC43D4243B5685B840');
});

test('isValidMac accepts the right value and rejects tampering', () => {
  const signed = { ...params, CheckMacValue: checkMacValue(params, KEY, IV) };
  assert.equal(isValidMac(signed, KEY, IV), true);
  assert.equal(isValidMac({ ...signed, TotalAmount: '1' }, KEY, IV), false);
  assert.equal(isValidMac({ ...params }, KEY, IV), false);
});
