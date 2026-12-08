import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { wholeTwd, type OrderSnapshot, type PricedVariant } from './order-snapshot.js';

export interface CreatedOrder {
  id: string;
  name: string;
}

/**
 * Shopify Admin GraphQL API. Needs a custom app token with read_products and write_orders.
 * https://shopify.dev/docs/api/admin-graphql/latest/mutations/orderCreate
 */
@Injectable()
export class ShopifyClient {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get configured(): boolean {
    return Boolean(this.config.shopify.shop && this.config.shopify.adminToken);
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const { shop, adminToken, apiVersion } = this.config.shopify;
    const res = await fetch(`https://${shop}/admin/api/${apiVersion}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': adminToken },
      body: JSON.stringify({ query, variables }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Shopify HTTP ${res.status}: ${text.slice(0, 300)}`);
    const json = JSON.parse(text) as { data?: T; errors?: Array<{ message: string }> };
    if (json.errors?.length) throw new Error(`Shopify: ${json.errors.map((e) => e.message).join('; ')}`);
    return json.data as T;
  }

  /** Current prices from Shopify. Never trust prices that the browser sends. */
  async priceVariants(ids: string[]): Promise<PricedVariant[]> {
    const data = await this.graphql<{
      nodes: Array<null | {
        id: string;
        title: string;
        sku: string | null;
        price: string;
        availableForSale: boolean;
        product: { title: string; status: string };
      }>;
      shop: { currencyCode: string };
    }>(
      `query Variants($ids: [ID!]!) {
        shop { currencyCode }
        nodes(ids: $ids) {
          ... on ProductVariant { id title sku price availableForSale product { title status } }
        }
      }`,
      { ids },
    );
    if (data.shop.currencyCode !== 'TWD') throw new Error(`Store currency is ${data.shop.currencyCode}, not TWD`);
    return data.nodes
      .filter((n): n is NonNullable<typeof n> => Boolean(n?.id) && n!.availableForSale && n!.product.status === 'ACTIVE')
      .map((n) => ({
        variantId: n.id,
        title: n.title && n.title !== 'Default Title' ? `${n.product.title} - ${n.title}` : n.product.title,
        sku: n.sku ?? undefined,
        unitPrice: wholeTwd(n.price),
      }));
  }

  /** A paid order for one ECPay charge. Shopify fulfils it like any other order. */
  async createPaidOrder(input: {
    tradeNo: string;
    chargeKey: string;
    chargeNo: number;
    snapshot: OrderSnapshot;
    gwsr?: string;
    processedAt?: string;
    test: boolean;
  }): Promise<CreatedOrder> {
    const { snapshot: s } = input;
    if (!s.shipping) throw new Error('No shipping details');
    const money = (amount: number) => ({ shopMoney: { amount: String(amount), currencyCode: 'TWD' } });
    const order = {
      currency: 'TWD',
      email: s.shipping.email,
      phone: s.shipping.phone,
      shippingAddress: {
        firstName: s.shipping.firstName,
        lastName: s.shipping.lastName,
        phone: s.shipping.phone,
        address1: s.shipping.address1,
        city: s.shipping.city,
        zip: s.shipping.zip,
        countryCode: s.shipping.countryCode,
      },
      // Locked prices: the amount ECPay charged, not today's Shopify price.
      lineItems: s.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity, priceSet: money(i.unitPrice) })),
      shippingLines: s.shippingFee > 0 ? [{ title: 'Subscription shipping', priceSet: money(s.shippingFee) }] : [],
      financialStatus: 'PAID',
      transactions: [
        {
          kind: 'SALE',
          status: 'SUCCESS',
          gateway: 'ECPay recurring',
          authorizationCode: input.gwsr,
          amountSet: money(s.total),
          test: input.test,
        },
      ],
      tags: ['ecpay-subscription', `sub:${input.tradeNo}`],
      sourceIdentifier: input.chargeKey,
      note: `ECPay recurring charge ${input.chargeNo} of subscription ${input.tradeNo}`,
      test: input.test,
    };
    const data = await this.graphql<{
      orderCreate: { order: CreatedOrder | null; userErrors: Array<{ field: string[]; message: string }> };
    }>(
      `mutation OrderCreate($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
        orderCreate(order: $order, options: $options) {
          order { id name }
          userErrors { field message }
        }
      }`,
      { order, options: { inventoryBehaviour: 'DECREMENT_OBEYING_POLICY', sendReceipt: true } },
    );
    const { order: created, userErrors } = data.orderCreate;
    if (userErrors.length || !created) {
      throw new Error(`orderCreate: ${userErrors.map((e) => `${e.field?.join('.')}: ${e.message}`).join('; ') || 'no order'}`);
    }
    return created;
  }
}
