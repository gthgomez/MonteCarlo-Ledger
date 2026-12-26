// Explicit test-only SDK boundary. No environment discovery, client endpoint,
// redirect handler or automatic network call.
import Stripe from "stripe";
import type { Receipt } from "./receipts";
import type { Interval } from "./access";

import { offers } from "./offers";

export class StripeTest {
  private readonly sdk: Stripe;
  constructor(key: string, httpClient?: Stripe.HttpClient) {
    if (!key.startsWith("sk_test_")) throw Error("Test mode required");
    this.sdk = new Stripe(key, { httpClient, maxNetworkRetries: 0 });
  }

  // The caller must resolve the customer, attempt and account IDs server-side.
  // Keep attempt stable across retries until session expiration or completion.
  async checkout(customer: string, attempt: string, interval: Interval, consent: boolean) {
    if (consent !== true || !customer || !attempt || !["month","year"].includes(interval)) {
      throw Error("Choose and consent to a renewal period");
    }
    const offer = offers[interval];
    const session = await this.sdk.checkout.sessions.create({
      mode: "subscription", customer,
      subscription_data: { metadata: { plan: "ledger_plus_v1" } },
      line_items: [{ quantity: 1, price_data: {
        currency: "usd", unit_amount: offer.cents, recurring: { interval },
        product_data: {name: "MonteCarlo Ledger Plus"},
      }}],
      custom_text: {submit: {message: offer.label + " Cancel in the billing portal before renewal."}},
      consent_collection: {terms_of_service: "required"},
      success_url: "http://localhost:3000/?checkout=returned",
      cancel_url: "http://localhost:3000/?checkout=abandoned",
    }, { idempotencyKey: `plus-${customer}-${attempt}` });
    if (session.livemode !== false || !session.url?.startsWith("https://checkout.stripe.com/")) {
      throw Error("Test session unavailable");
    }
    return session.url;
  }

  async manage(customer: string) {
    const session = await this.sdk.billingPortal.sessions.create({
      customer, return_url: "http://localhost:3000/",
    });
    if (session.livemode !== false || !session.url.startsWith("https://billing.stripe.com/")) {
      throw Error("Test portal unavailable");
    }
    return session.url;
  }

  // Only the simple, full-price, single-charge Plus offer is supported.
  // Always look up customer from the authenticated server account mapping.
  async verify(account: string, customer: string, purchase: string): Promise<Receipt> {
    const sub = await this.sdk.subscriptions.retrieve(purchase, {
      expand: ["latest_invoice.payments"],
    });
    const item = sub.items.data[0];
    const price = item?.price;
    const period = price?.recurring?.interval;
    const interval = period === "month" ? "month" : period === "year" ? "year" : null;
    if (sub.livemode !== false || sub.id !== purchase || sub.customer !== customer
        || sub.metadata.plan !== "ledger_plus_v1" || sub.items.has_more || sub.items.data.length !== 1
        || item.quantity !== 1 || price.currency !== "usd" || price.recurring?.interval_count !== 1
        || !interval || price.unit_amount !== offers[interval].cents) {
      throw Error("Unexpected test subscription");
    }
    const receipt: Receipt = {
      provider: "stripe", account, purchase, interval, status: "failed",
      until: Math.min(item.current_period_end, sub.cancel_at ?? Infinity) * 1000,
    };
    if (sub.status === "canceled") return { ...receipt, status: "revoked" };
    if (sub.status !== "active" || sub.pause_collection) return receipt;
    const invoice = sub.latest_invoice;
    if (!invoice || typeof invoice === "string" || invoice.status !== "paid"
        || invoice.customer !== customer || invoice.amount_paid !== price.unit_amount
        || !invoice.payments || invoice.payments.has_more || invoice.payments.data.length !== 1) return receipt;
    // Exact totals alone cannot distinguish tax plus a discount, a credit,
    // or a prorated change from a regular full-price period. Hold every
    // unsupported shape for reconciliation, including incomplete expansions.
    const line = invoice.lines?.data[0];
    const details = line?.parent?.subscription_item_details;
    if (invoice.livemode !== false || !invoice.id || invoice.currency !== "usd" ||
        !["subscription_create","subscription_cycle"].includes(invoice.billing_reason ?? "") ||
        invoice.amount_due !== price.unit_amount || invoice.subtotal !== price.unit_amount ||
        invoice.total !== price.unit_amount || invoice.amount_remaining !== 0 ||
        invoice.starting_balance !== 0 || invoice.ending_balance !== 0 ||
        invoice.total_discount_amounts === undefined || invoice.total_discount_amounts?.length ||
        invoice.total_taxes === undefined || invoice.total_taxes?.length ||
        !line || invoice.lines.has_more !== false || invoice.lines.data.length !== 1 ||
        line.amount !== price.unit_amount || line.currency !== "usd" || line.quantity !== 1 ||
        line.parent?.type !== "subscription_item_details" || !details ||
        details.subscription !== sub.id || !item.id || details.subscription_item !== item.id ||
        details.proration !== false || line.taxes?.length || line.discount_amounts?.length) return receipt;
    const payment = invoice.payments.data[0];
    if (payment.livemode !== false || payment.currency !== "usd" || payment.invoice !== invoice.id ||
        payment.amount_paid !== price.unit_amount) return receipt;
    const intentId = payment.payment.payment_intent;
    if (payment.status !== "paid" || typeof intentId !== "string") return receipt;
    const intent = await this.sdk.paymentIntents.retrieve(intentId, { expand: ["latest_charge"] });
    const charge = intent.latest_charge;
    if (intent.livemode !== false || intent.id !== intentId || intent.customer !== customer || intent.status !== "succeeded"
        || intent.currency !== "usd" || intent.amount_received !== price.unit_amount
        || !charge || typeof charge === "string" || charge.livemode !== false || charge.disputed !== false ||
        !charge.paid || charge.payment_intent !== intentId || !Number.isSafeInteger(charge.amount_refunded) ||
        charge.amount_refunded < 0
        || charge.customer !== customer || charge.currency !== "usd" || charge.amount !== price.unit_amount) return receipt;
    if (charge.amount_refunded > 0) return { ...receipt, status: "refunded" };
    return { ...receipt, status: sub.cancel_at_period_end || sub.cancel_at ? "canceling" : "active" };
  }

  notification(payload: string, signature: string, signingSecret: string) {
    if (!signingSecret) throw Error("Unconfigured webhook");
    const event = this.sdk.webhooks.constructEvent(payload, signature, signingSecret);
    if (event.livemode !== false) throw Error("Live event rejected");
    switch (event.type) {
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      case "charge.refunded":
      case "invoice.payment_failed":
      case "invoice.paid": {
        const customer = event.data.object.customer;
        if (typeof customer !== "string" || !customer) throw Error("Missing customer");
        return customer;
      }
      default: return null;
    }
  }
}
