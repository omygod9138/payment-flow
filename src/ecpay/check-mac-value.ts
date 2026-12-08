import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * ECPay CheckMacValue (SHA256, EncryptType=1).
 * Spec: https://developers.ecpay.com.tw/2902/ and https://developers.ecpay.com.tw/2904/
 * encodeURIComponent keeps - _ . ! * ( ) unencoded, like ECPay's .NET-style encoding.
 */
export function checkMacValue(
  params: Record<string, string>,
  hashKey: string,
  hashIV: string,
): string {
  const query = Object.keys(params)
    .filter((k) => k !== 'CheckMacValue')
    .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
    .map((k) => `${k}=${params[k]}`)
    .join('&');

  const encoded = encodeURIComponent(`HashKey=${hashKey}&${query}&HashIV=${hashIV}`)
    .replace(/%20/g, '+')
    .replace(/~/g, '%7e')
    .replace(/'/g, '%27')
    .toLowerCase();

  return createHash('sha256').update(encoded).digest('hex').toUpperCase();
}

export function isValidMac(
  body: Record<string, string>,
  hashKey: string,
  hashIV: string,
): boolean {
  const expected = Buffer.from(checkMacValue(body, hashKey, hashIV));
  const actual = Buffer.from(String(body.CheckMacValue ?? '').toUpperCase());
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
