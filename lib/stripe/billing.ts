import "server-only";
import type Stripe from "stripe";
import { PLAN } from "@/lib/config";
import { appUrl } from "@/lib/env-public";
import { getPathname } from "@/lib/i18n/navigation";
import type { Locale } from "@/lib/i18n/routing";
import { createAdminClient } from "@/lib/supabase/admin";
import { fullName } from "@/lib/utils";
import { requireStripe } from "./client";
import { PRO_LOOKUP_KEY, STRIPE_APP } from "./setup";

export class BillingError extends Error {
  constructor(
    readonly code: "not_configured" | "pack_not_found" | "no_customer" | "stripe_error",
    message?: string,
  ) {
    super(message ?? code);
  }
}

function billingUrl(locale: Locale, query = "") {
  return appUrl(`${getPathname({ href: "/app/billing", locale })}${query}`);
}

/** Returns the Stripe customer of a user, creating (and storing) it on first use. */
export async function ensureCustomer(userId: string): Promise<string> {
  const stripe = requireStripe();
  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("email, first_name, last_name, company_name, locale, stripe_customer_id")
    .eq("id", userId)
    .single();
  if (!profile) throw new BillingError("no_customer");
  if (profile.stripe_customer_id) return profile.stripe_customer_id;
  const customer = await stripe.customers.create(
    {
      email: profile.email,
      name:
        profile.company_name || fullName(profile.first_name, profile.last_name) || profile.email,
      preferred_locales: [profile.locale],
      metadata: { app: STRIPE_APP, user_id: userId },
    },
    { idempotencyKey: `customer:${userId}` },
  );
  // Only set when still empty (concurrent checkouts must not overwrite each other).
  const { data: updated } = await admin
    .from("profiles")
    .update({ stripe_customer_id: customer.id })
    .eq("id", userId)
    .is("stripe_customer_id", null)
    .select("stripe_customer_id")
    .maybeSingle();
  if (updated?.stripe_customer_id) return updated.stripe_customer_id;
  const { data: again } = await admin
    .from("profiles")
    .select("stripe_customer_id")
    .eq("id", userId)
    .single();
  return again?.stripe_customer_id ?? customer.id;
}

/** Where Stripe sends the customer back; partner integrations pass their own URLs. */
export type ReturnUrls = { successUrl: string; cancelUrl: string };
/**
 * Embedded Checkout (mounted by a partner in its own page): Stripe only redirects when the payment
 * method requires it (3-D Secure, bank apps), to `returnUrl` (may carry {CHECKOUT_SESSION_ID}).
 */
export type EmbeddedReturn = { embedded: true; returnUrl: string };
export type CheckoutTarget = ReturnUrls | EmbeddedReturn;

export type EmbeddedCheckout = { sessionId: string; clientSecret: string };

const checkoutBase = (
  customer: string,
  locale: Locale,
  userId: string,
  target?: CheckoutTarget,
): Stripe.Checkout.SessionCreateParams => ({
  customer,
  client_reference_id: userId,
  locale,
  automatic_tax: { enabled: true },
  customer_update: { address: "auto", name: "auto" },
  billing_address_collection: "auto",
  tax_id_collection: { enabled: true },
  // Stripe rejects success_url / cancel_url on embedded sessions.
  ...(target && "embedded" in target
    ? {
        ui_mode: "embedded_page",
        redirect_on_completion: "if_required",
        return_url: target.returnUrl,
      }
    : {
        success_url:
          target?.successUrl ??
          billingUrl(locale, "?checkout=success&session_id={CHECKOUT_SESSION_ID}"),
        cancel_url: target?.cancelUrl ?? billingUrl(locale, "?checkout=canceled"),
      }),
});

function hostedUrl(session: Stripe.Checkout.Session): string {
  if (!session.url) throw new BillingError("stripe_error", "Checkout session without URL");
  return session.url;
}

function embedded(session: Stripe.Checkout.Session): EmbeddedCheckout {
  if (!session.client_secret)
    throw new BillingError("stripe_error", "Embedded checkout session without client secret");
  return { sessionId: session.id, clientSecret: session.client_secret };
}

let cachedProPrice: string | undefined;

/** STRIPE_PRICE_PRO_MONTHLY, or the price created by the Stripe setup (found by lookup key). */
async function proPriceId(stripe: Stripe): Promise<string> {
  const fromEnv = process.env.STRIPE_PRICE_PRO_MONTHLY;
  if (fromEnv) return fromEnv;
  if (cachedProPrice) return cachedProPrice;
  const { data } = await stripe.prices.list({
    lookup_keys: [PRO_LOOKUP_KEY],
    active: true,
    limit: 1,
  });
  if (!data[0])
    throw new BillingError("not_configured", "No Pro price: run the Stripe setup first");
  cachedProPrice = data[0].id;
  return cachedProPrice;
}

async function subscriptionSession(
  userId: string,
  locale: Locale,
  target?: CheckoutTarget,
): Promise<Stripe.Checkout.Session> {
  const stripe = requireStripe();
  const price = await proPriceId(stripe);
  const customer = await ensureCustomer(userId);
  return stripe.checkout.sessions.create({
    ...checkoutBase(customer, locale, userId, target),
    mode: "subscription",
    line_items: [{ price, quantity: 1 }],
    allow_promotion_codes: true,
    subscription_data: { metadata: { app: STRIPE_APP, user_id: userId, plan: PLAN.slug } },
    metadata: { app: STRIPE_APP, user_id: userId, kind: "subscription" },
  });
}

export async function createSubscriptionCheckout(
  userId: string,
  locale: Locale,
  urls?: ReturnUrls,
): Promise<string> {
  return hostedUrl(await subscriptionSession(userId, locale, urls));
}

async function packSession(
  userId: string,
  locale: Locale,
  packSlug: string,
  target?: CheckoutTarget,
): Promise<Stripe.Checkout.Session> {
  const admin = createAdminClient();
  const { data: pack } = await admin
    .from("credit_packs")
    .select("*")
    .eq("slug", packSlug)
    .eq("active", true)
    .maybeSingle();
  if (!pack) throw new BillingError("pack_not_found");
  if (!pack.stripe_price_id)
    throw new BillingError(
      "not_configured",
      `Pack ${packSlug} has no stripe_price_id (run pnpm stripe:setup)`,
    );
  const stripe = requireStripe();
  const customer = await ensureCustomer(userId);
  const metadata = {
    app: STRIPE_APP,
    user_id: userId,
    kind: pack.kind === "sms" ? "sms_pack" : "pack",
    pack_id: pack.id,
    credits: String(pack.credits),
  };
  return stripe.checkout.sessions.create({
    ...checkoutBase(customer, locale, userId, target),
    mode: "payment",
    line_items: [{ price: pack.stripe_price_id, quantity: 1 }],
    allow_promotion_codes: true,
    invoice_creation: { enabled: true, invoice_data: { metadata } },
    // Keeps the card for automatic top-ups (D-040).
    payment_intent_data: { metadata, setup_future_usage: "off_session" },
    metadata,
  });
}

export async function createPackCheckout(
  userId: string,
  locale: Locale,
  packSlug: string,
  urls?: ReturnUrls,
): Promise<string> {
  return hostedUrl(await packSession(userId, locale, packSlug, urls));
}

/** Embedded Checkout session for the Pro plan or a pack (same products, metadata and webhooks). */
export async function createEmbeddedCheckout(
  userId: string,
  locale: Locale,
  product: { type: "subscription" } | { type: "pack"; slug: string },
  returnUrl: string,
): Promise<EmbeddedCheckout> {
  const target: EmbeddedReturn = { embedded: true, returnUrl };
  return embedded(
    product.type === "subscription"
      ? await subscriptionSession(userId, locale, target)
      : await packSession(userId, locale, product.slug, target),
  );
}

const STATUSES = ["open", "complete", "expired"] as const;

export type CheckoutStatus = {
  id: string;
  status: (typeof STATUSES)[number];
  payment_status: string;
  mode: string;
};

/** Status of a checkout session created for `userId`; null when it is not theirs (or unknown). */
export async function getCheckoutStatus(
  userId: string,
  sessionId: string,
): Promise<CheckoutStatus | null> {
  const stripe = requireStripe();
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 404) return null;
    throw new BillingError("stripe_error", (error as Error).message);
  }
  const owner = session.metadata?.user_id ?? session.client_reference_id;
  if (session.metadata?.app !== STRIPE_APP || owner !== userId) return null;
  const status = STATUSES.find((st) => st === session.status);
  if (!status) return null;
  return {
    id: session.id,
    status,
    payment_status: session.payment_status,
    mode: session.mode,
  };
}

let portalConfigId: Promise<string | undefined> | null = null;

/** Portal configuration created by the Stripe setup (metadata app=docufirma); account default otherwise. */
function docufirmaPortalConfig(stripe: Stripe): Promise<string | undefined> {
  portalConfigId ??= stripe.billingPortal.configurations
    .list({ limit: 100, active: true })
    .then((list) => list.data.find((c) => c.metadata?.app === STRIPE_APP)?.id)
    .catch(() => {
      portalConfigId = null;
      return undefined;
    });
  return portalConfigId;
}

export async function createPortalSession(
  userId: string,
  locale: Locale,
  returnUrl?: string,
): Promise<string> {
  const stripe = requireStripe();
  const [customer, configuration] = await Promise.all([
    ensureCustomer(userId),
    docufirmaPortalConfig(stripe),
  ]);
  const session = await stripe.billingPortal.sessions.create({
    customer,
    locale,
    return_url: returnUrl ?? billingUrl(locale),
    ...(configuration ? { configuration } : {}),
  });
  return session.url;
}

export type InvoiceSummary = {
  id: string;
  number: string | null;
  date: string;
  total: number;
  currency: string;
  status: string | null;
  url: string | null;
  pdf: string | null;
};

export async function listInvoices(customerId: string | null): Promise<InvoiceSummary[] | null> {
  if (!customerId) return [];
  try {
    const stripe = requireStripe();
    const invoices = await stripe.invoices.list({ customer: customerId, limit: 12 });
    return invoices.data.map((i) => ({
      id: i.id ?? "",
      number: i.number,
      date: new Date(i.created * 1000).toISOString(),
      total: i.total,
      currency: i.currency,
      status: i.status,
      url: i.hosted_invoice_url ?? null,
      pdf: i.invoice_pdf ?? null,
    }));
  } catch (error) {
    console.error("[stripe] invoices.list failed", (error as Error).message);
    return null;
  }
}
