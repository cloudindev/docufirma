import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { deleteUserAccount } from "@/lib/account/delete";
import { hasActivePlan } from "@/lib/credits";
import { saveAutoRechargeSettings } from "@/lib/credits/auto-recharge";
import {
  BillingError,
  createEmbeddedCheckout,
  createPackCheckout,
  createPortalSession,
  createSubscriptionCheckout,
  getCheckoutStatus,
} from "@/lib/stripe/billing";
import { stripePublishableKey } from "@/lib/stripe/publishable-key";
import { fullName } from "@/lib/utils";
import { serializeAccount } from "./accounts";
import type { PartnerContext } from "./auth";
import { ApiError, notFound } from "./http";
import { assertReturnUrl } from "./return-url";
import { generateWebhookSecret } from "./keys";
import { assertWebhookUrl, deliverPartnerWebhook } from "./webhooks";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Payloads ─────────────────────────────────────────────────────────────────
const name = (max: number) => z.string().trim().min(1).max(max);

export const createAccountIn = z
  .object({
    external_id: z.string().trim().min(1).max(200),
    email: z.email().max(254),
    first_name: name(80),
    last_name: name(120),
    company_name: z.string().trim().max(160).optional(),
    tax_id: z
      .string()
      .trim()
      .toUpperCase()
      .max(32)
      .regex(/^[A-Z0-9-]*$/)
      .optional(),
    locale: z.enum(["es", "en"]).optional(),
  })
  .strict();

export const updateAccountIn = createAccountIn
  .omit({ external_id: true, email: true })
  .partial()
  .strict();

export const listAccountsQuery = z.object({
  external_id: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  starting_after: z.uuid().optional(),
});

export const checkoutIn = z
  .object({
    type: z.enum(["subscription", "pack"]),
    pack: z.string().trim().max(40).optional(),
    /** "embedded": Stripe Embedded Checkout mounted in the partner's page (client secret). */
    ui_mode: z.enum(["embedded"]).optional(),
    success_url: z.url().max(1000).optional(),
    cancel_url: z.url().max(1000).optional(),
    /** Embedded only: where Stripe returns after a redirect-based payment (3-D Secure, bank app). */
    return_url: z.url().max(1000).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.type === "pack" && !v.pack)
      ctx.addIssue({ code: "custom", path: ["pack"], message: "Required for type `pack`." });
    const required = v.ui_mode === "embedded" ? ["return_url"] : ["success_url", "cancel_url"];
    for (const field of required)
      if (!v[field as "return_url"])
        ctx.addIssue({ code: "custom", path: [field], message: "Required." });
  });

export const CHECKOUT_SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

export const portalIn = z.object({ return_url: z.url().max(1000) }).strict();

export const autoRechargeIn = z
  .object({
    kind: z.enum(["signatures", "sms"]),
    enabled: z.boolean(),
    threshold: z.number().int().min(0).max(1000),
    pack: z.string().trim().min(1).max(40),
  })
  .strict();

export const webhookIn = z.object({ url: z.url().max(500) }).strict();

// ── Helpers ──────────────────────────────────────────────────────────────────

async function ownedAccount(ctx: PartnerContext, id: string) {
  if (!UUID.test(id)) throw notFound("Account");
  const { data } = await ctx.admin
    .from("profiles")
    .select("id, email, locale")
    .eq("id", id)
    .eq("partner_id", ctx.partner.id)
    .maybeSingle();
  if (!data) throw notFound("Account");
  return data;
}

async function accountView(ctx: PartnerContext, id: string) {
  const account = await serializeAccount(ctx.admin, id);
  if (!account) throw notFound("Account");
  return account;
}

function billingError(e: unknown): never {
  if (e instanceof BillingError) {
    if (e.code === "pack_not_found")
      throw new ApiError(422, "pack_not_found", "Unknown or inactive pack.");
    if (e.code === "not_configured")
      throw new ApiError(503, "payments_unavailable", "Payments are not configured yet.");
    throw new ApiError(
      502,
      "payments_error",
      "The payment provider is not available. Retry later.",
    );
  }
  // Stripe SDK errors (invalid parameters, card errors, outages): logged, never leaked as a 500.
  const stripeType = (e as { type?: unknown } | null)?.type;
  if (typeof stripeType === "string" && stripeType.startsWith("Stripe")) {
    console.error(`[partner] stripe ${stripeType}:`, (e as Error).message);
    throw new ApiError(502, "payments_error", "The payment provider rejected the request.");
  }
  throw e;
}

// ── Accounts ─────────────────────────────────────────────────────────────────

/** Creates the sub-account of a CRM customer (idempotent per `external_id`). */
export async function createAccount(ctx: PartnerContext, input: z.infer<typeof createAccountIn>) {
  const { data: existing } = await ctx.admin
    .from("profiles")
    .select("id")
    .eq("partner_id", ctx.partner.id)
    .eq("partner_external_id", input.external_id)
    .maybeSingle();
  if (existing) return { created: false, account: await accountView(ctx, existing.id) };

  const locale = input.locale ?? "es";
  // The customer never signs in on docufirma.es (they can later set a password with
  // "forgot password" if they want to); the email is confirmed by the partner.
  const { data: created, error } = await ctx.admin.auth.admin.createUser({
    email: input.email,
    email_confirm: true,
    password: randomBytes(24).toString("base64url"),
    user_metadata: {
      first_name: input.first_name,
      last_name: input.last_name,
      full_name: fullName(input.first_name, input.last_name),
      locale,
      partner: ctx.partner.name,
    },
  });
  if (error || !created?.user) {
    const msg = error?.message ?? "";
    if (/already|registered|exists/i.test(msg))
      throw new ApiError(
        409,
        "email_in_use",
        "There is already a DocuFirma account with this email. Use another email for this customer.",
      );
    throw new Error(`create user: ${msg}`);
  }
  const userId = created.user.id;
  // The sign-up trigger creates the profile; provision_user is idempotent.
  await ctx.admin.rpc("provision_user", { p_user_id: userId });
  const { error: upErr } = await ctx.admin
    .from("profiles")
    .update({
      partner_id: ctx.partner.id,
      partner_external_id: input.external_id,
      first_name: input.first_name,
      last_name: input.last_name,
      company_name: input.company_name || null,
      tax_id: input.tax_id || null,
      locale,
      onboarding_completed: true,
    })
    .eq("id", userId);
  if (upErr) {
    // Lost a race with a concurrent request for the same external id: undo and return theirs.
    await ctx.admin.auth.admin.deleteUser(userId);
    const { data: winner } = await ctx.admin
      .from("profiles")
      .select("id")
      .eq("partner_id", ctx.partner.id)
      .eq("partner_external_id", input.external_id)
      .maybeSingle();
    if (winner) return { created: false, account: await accountView(ctx, winner.id) };
    throw new Error(`link profile: ${upErr.message}`);
  }
  return { created: true, account: await accountView(ctx, userId) };
}

export async function listAccounts(ctx: PartnerContext, q: z.infer<typeof listAccountsQuery>) {
  let query = ctx.admin
    .from("profiles")
    .select("id, created_at")
    .eq("partner_id", ctx.partner.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(q.limit + 1);
  if (q.external_id) query = query.eq("partner_external_id", q.external_id);
  if (q.starting_after) {
    const { data: cursor } = await ctx.admin
      .from("profiles")
      .select("created_at")
      .eq("id", q.starting_after)
      .eq("partner_id", ctx.partner.id)
      .maybeSingle();
    if (!cursor) throw notFound("Account");
    query = query.lt("created_at", cursor.created_at);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const page = rows.slice(0, q.limit);
  const accounts = await Promise.all(page.map((r) => serializeAccount(ctx.admin, r.id)));
  return {
    object: "list" as const,
    data: accounts.filter(Boolean),
    has_more: rows.length > q.limit,
  };
}

export async function getAccount(ctx: PartnerContext, id: string) {
  await ownedAccount(ctx, id);
  return accountView(ctx, id);
}

export async function updateAccount(
  ctx: PartnerContext,
  id: string,
  input: z.infer<typeof updateAccountIn>,
) {
  await ownedAccount(ctx, id);
  const patch = {
    ...(input.first_name !== undefined ? { first_name: input.first_name } : {}),
    ...(input.last_name !== undefined ? { last_name: input.last_name } : {}),
    ...(input.company_name !== undefined ? { company_name: input.company_name || null } : {}),
    ...(input.tax_id !== undefined ? { tax_id: input.tax_id || null } : {}),
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
  };
  if (Object.keys(patch).length) {
    const { error } = await ctx.admin.from("profiles").update(patch).eq("id", id);
    if (error) throw new Error(error.message);
  }
  return accountView(ctx, id);
}

/** Deletes the sub-account (module deactivated and data erased; Stripe plan canceled). */
export async function deleteAccount(ctx: PartnerContext, id: string) {
  await ownedAccount(ctx, id);
  if (!(await deleteUserAccount(ctx.admin, id))) throw new Error("could not delete the account");
  return { id, object: "account" as const, deleted: true };
}

// ── Billing (each customer pays DocuFirma) ───────────────────────────────────

export async function createCheckout(
  ctx: PartnerContext,
  id: string,
  input: z.infer<typeof checkoutIn>,
) {
  const account = await ownedAccount(ctx, id);
  const hosts = ctx.partner.return_hosts;
  const locale = account.locale === "en" ? "en" : "es";
  if (input.ui_mode === "embedded") {
    const returnUrl = assertReturnUrl(input.return_url!, hosts, "return_url");
    // Checked before creating anything: the browser needs it to mount the session.
    const publishableKey = stripePublishableKey();
    if (!publishableKey)
      throw new ApiError(
        503,
        "payments_unavailable",
        "Embedded checkout is not configured yet. Use the hosted checkout (no ui_mode).",
      );
    if (input.type === "subscription" && (await hasActivePlan(ctx.admin, id)))
      throw new ApiError(409, "already_subscribed", "The account already has an active Pro plan.");
    try {
      const session = await createEmbeddedCheckout(
        id,
        locale,
        input.type === "subscription"
          ? { type: "subscription" }
          : { type: "pack", slug: input.pack! },
        returnUrl,
      );
      return {
        object: "checkout_session" as const,
        type: input.type,
        ui_mode: "embedded" as const,
        session_id: session.sessionId,
        client_secret: session.clientSecret,
        publishable_key: publishableKey,
      };
    } catch (e) {
      billingError(e);
    }
  }
  const urls = {
    successUrl: assertReturnUrl(input.success_url!, hosts, "success_url"),
    cancelUrl: assertReturnUrl(input.cancel_url!, hosts, "cancel_url"),
  };
  if (input.type === "subscription" && (await hasActivePlan(ctx.admin, id)))
    throw new ApiError(409, "already_subscribed", "The account already has an active Pro plan.");
  try {
    const url =
      input.type === "subscription"
        ? await createSubscriptionCheckout(id, locale, urls)
        : await createPackCheckout(id, locale, input.pack!, urls);
    return { object: "checkout_session" as const, type: input.type, url };
  } catch (e) {
    billingError(e);
  }
}

/** Status of a checkout session of this account (to confirm a payment after a redirect). */
export async function getCheckout(ctx: PartnerContext, id: string, sessionId: string) {
  await ownedAccount(ctx, id);
  if (!CHECKOUT_SESSION_ID.test(sessionId)) throw notFound("Checkout session");
  let found;
  try {
    found = await getCheckoutStatus(id, sessionId);
  } catch (e) {
    billingError(e);
  }
  if (!found) throw notFound("Checkout session");
  return {
    object: "checkout_session" as const,
    id: found.id,
    type: found.mode === "subscription" ? ("subscription" as const) : ("pack" as const),
    status: found.status,
    payment_status: found.payment_status,
  };
}

export async function createBillingPortal(
  ctx: PartnerContext,
  id: string,
  input: z.infer<typeof portalIn>,
) {
  const account = await ownedAccount(ctx, id);
  const returnUrl = assertReturnUrl(input.return_url, ctx.partner.return_hosts, "return_url");
  try {
    const url = await createPortalSession(id, account.locale === "en" ? "en" : "es", returnUrl);
    return { object: "billing_portal_session" as const, url };
  } catch (e) {
    billingError(e);
  }
}

export async function setAutoRecharge(
  ctx: PartnerContext,
  id: string,
  input: z.infer<typeof autoRechargeIn>,
) {
  await ownedAccount(ctx, id);
  const res = await saveAutoRechargeSettings(id, {
    kind: input.kind,
    enabled: input.enabled,
    threshold: input.threshold,
    packSlug: input.pack,
  });
  if (res === "invalid_pack")
    throw new ApiError(422, "pack_not_found", `Unknown or inactive ${input.kind} pack.`);
  if (res === "error") throw new Error("could not save the automatic top-up");
  return accountView(ctx, id);
}

export async function listPacks(ctx: PartnerContext) {
  const { data } = await ctx.admin
    .from("credit_packs")
    .select("slug, kind, credits, price_cents, currency")
    .eq("active", true)
    .order("sort_order");
  return {
    object: "list" as const,
    data: (data ?? []).map((p) => ({
      object: "pack" as const,
      slug: p.slug,
      kind: p.kind,
      credits: p.credits,
      price_cents: p.price_cents,
      currency: p.currency,
      tax_included: true,
    })),
  };
}

// ── Partner webhook ──────────────────────────────────────────────────────────

async function webhookView(ctx: PartnerContext, revealSecret = false) {
  const { data } = await ctx.admin
    .from("partners")
    .select(
      "webhook_url, webhook_secret, webhook_last_delivery_at, webhook_last_status, webhook_last_error",
    )
    .eq("id", ctx.partner.id)
    .single();
  return {
    object: "webhook" as const,
    url: data?.webhook_url ?? null,
    ...(revealSecret && data?.webhook_secret ? { secret: data.webhook_secret } : {}),
    last_delivery_at: data?.webhook_last_delivery_at ?? null,
    last_status: data?.webhook_last_status ?? null,
    last_error: data?.webhook_last_error ?? null,
  };
}

export const getWebhook = (ctx: PartnerContext) => webhookView(ctx);

/** Sets the URL; the signing secret is returned when it is first generated. */
export async function setWebhook(ctx: PartnerContext, input: z.infer<typeof webhookIn>) {
  try {
    await assertWebhookUrl(input.url);
  } catch (e) {
    throw new ApiError(
      422,
      "invalid_webhook_url",
      `The webhook URL is not allowed: ${(e as Error).message}.`,
    );
  }
  const fresh = !ctx.partner.webhook_secret;
  const { error } = await ctx.admin
    .from("partners")
    .update({
      webhook_url: input.url,
      ...(fresh ? { webhook_secret: generateWebhookSecret() } : {}),
    })
    .eq("id", ctx.partner.id);
  if (error) throw new Error(error.message);
  return webhookView(ctx, fresh);
}

export async function rotateWebhookSecret(ctx: PartnerContext) {
  const { error } = await ctx.admin
    .from("partners")
    .update({ webhook_secret: generateWebhookSecret() })
    .eq("id", ctx.partner.id);
  if (error) throw new Error(error.message);
  return webhookView(ctx, true);
}

export async function deleteWebhook(ctx: PartnerContext) {
  await ctx.admin
    .from("partners")
    .update({ webhook_url: null, webhook_secret: null })
    .eq("id", ctx.partner.id);
  return { object: "webhook" as const, deleted: true };
}

export async function testWebhook(ctx: PartnerContext) {
  const { data: partner } = await ctx.admin
    .from("partners")
    .select("id, webhook_url, webhook_secret")
    .eq("id", ctx.partner.id)
    .single();
  const res = await deliverPartnerWebhook(ctx.admin, partner!, {
    id: `evt_test_${randomBytes(8).toString("hex")}`,
    object: "event",
    type: "ping",
    created_at: new Date().toISOString(),
    data: {},
  });
  if (!res.ok)
    throw new ApiError(
      502,
      "webhook_failed",
      `The test event could not be delivered: ${res.error}.`,
    );
  return { object: "webhook_test" as const, delivered: true, status: res.status };
}
