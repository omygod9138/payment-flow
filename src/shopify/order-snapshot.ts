import type { PeriodType } from '../plans.js';

/** One cart line, as the theme snippet sends it from Shopify's /cart.js. */
export interface CartLineInput {
  variantId: string; // numeric id or gid://shopify/ProductVariant/<id>
  quantity: number;
  /** From /cart.js, in the currency's subunit. Trusted only when no Admin API token is set (demo mode). */
  price?: number;
  title?: string;
}

/** A variant with its price, from the Shopify Admin API (or the cart in demo mode). */
export interface PricedVariant {
  variantId: string; // gid
  title: string;
  sku?: string;
  /** Whole TWD. */
  unitPrice: number;
}

export interface OrderItem extends PricedVariant {
  quantity: number;
}

export interface ShippingDetails {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  address1: string;
  city: string;
  zip: string;
  countryCode: string; // ISO 3166-1 alpha-2, for example TW
}

/**
 * The order that repeats each period. Prices are locked here: ECPay charges the
 * same amount every period, so a later price change in Shopify does not apply.
 */
export interface OrderSnapshot {
  shop?: string;
  currency: 'TWD';
  items: OrderItem[];
  shippingFee: number;
  /** Items plus shipping. Equals TotalAmount and PeriodAmount at ECPay. */
  total: number;
  periodType: PeriodType;
  shipping?: ShippingDetails;
  /** true when prices came from the Admin API, false when from the browser (demo only). */
  pricesVerified: boolean;
}

export const MAX_LINES = 50;
export const MAX_QUANTITY = 99;

export function toVariantGid(id: string | number): string {
  const s = String(id).trim();
  if (/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(s)) return s;
  if (/^\d+$/.test(s)) return `gid://shopify/ProductVariant/${s}`;
  throw new Error(`Invalid variant id: ${s.slice(0, 40)}`);
}

/** Validates the lines and merges duplicate variants. */
export function normalizeLines(lines: unknown): Array<CartLineInput & { variantId: string }> {
  if (!Array.isArray(lines) || lines.length === 0) throw new Error('The cart is empty');
  if (lines.length > MAX_LINES) throw new Error(`At most ${MAX_LINES} cart lines`);
  const merged = new Map<string, CartLineInput & { variantId: string }>();
  for (const raw of lines as Array<Record<string, unknown>>) {
    const variantId = toVariantGid(String(raw?.variantId ?? raw?.variant_id ?? ''));
    const quantity = Number(raw?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      throw new Error(`Quantity must be 1-${MAX_QUANTITY}`);
    }
    const existing = merged.get(variantId);
    if (existing) {
      existing.quantity += quantity;
      if (existing.quantity > MAX_QUANTITY) throw new Error(`Quantity must be 1-${MAX_QUANTITY}`);
      continue;
    }
    merged.set(variantId, {
      variantId,
      quantity,
      price: raw?.price === undefined ? undefined : Number(raw.price),
      title: raw?.title === undefined ? undefined : String(raw.title).slice(0, 200),
    });
  }
  return [...merged.values()];
}

/** Shopify money string ("299.00") to whole TWD. ECPay takes whole TWD only. */
export function wholeTwd(amount: string | number): number {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0 || Math.round(n * 100) % 100 !== 0) {
    throw new Error(`Price ${amount} is not a whole TWD amount`);
  }
  return Math.round(n);
}

export function buildSnapshot(
  lines: Array<{ variantId: string; quantity: number }>,
  priced: PricedVariant[],
  opts: { shippingFee: number; periodType: PeriodType; pricesVerified: boolean; shop?: string },
): OrderSnapshot {
  const byId = new Map(priced.map((p) => [p.variantId, p]));
  const items: OrderItem[] = lines.map((l) => {
    const p = byId.get(l.variantId);
    if (!p) throw new Error(`Variant ${l.variantId} is not for sale`);
    return { ...p, quantity: l.quantity };
  });
  if (!Number.isInteger(opts.shippingFee) || opts.shippingFee < 0) throw new Error('Shipping fee must be whole TWD');
  const total = items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0) + opts.shippingFee;
  if (total <= 0) throw new Error('The order total must be more than 0');
  return {
    shop: opts.shop,
    currency: 'TWD',
    items,
    shippingFee: opts.shippingFee,
    total,
    periodType: opts.periodType,
    pricesVerified: opts.pricesVerified,
  };
}

/** ECPay ItemName: items separated by "#", 400 characters max. */
export function ecpayItemName(snapshot: OrderSnapshot): string {
  const clean = (s: string) => s.replace(/[#<>"'&]/g, ' ').trim();
  const names = snapshot.items.map((i) => `${clean(i.title)} x${i.quantity}`);
  if (snapshot.shippingFee > 0) names.push('Shipping');
  let out = names.join('#');
  if (out.length > 400) out = `${out.slice(0, 396)}...`;
  return out;
}

export function validateShipping(input: Record<string, unknown>): ShippingDetails {
  const get = (k: string, max = 120) => String(input?.[k] ?? '').trim().slice(0, max);
  const d: ShippingDetails = {
    email: get('email'),
    firstName: get('firstName', 60),
    lastName: get('lastName', 60),
    phone: get('phone', 30),
    address1: get('address1', 200),
    city: get('city', 60),
    zip: get('zip', 12),
    countryCode: get('countryCode', 2).toUpperCase() || 'TW',
  };
  const missing = (['email', 'lastName', 'phone', 'address1', 'city'] as const).filter((k) => !d[k]);
  if (missing.length) throw new Error(`Missing: ${missing.join(', ')}`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) throw new Error('A valid email is required');
  if (!/^[A-Z]{2}$/.test(d.countryCode)) throw new Error('countryCode must be 2 letters');
  return d;
}
