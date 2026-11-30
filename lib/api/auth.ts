import "server-only";
import { hasActivePlan } from "@/lib/credits";
import { rateLimit } from "@/lib/rate-limit";
import { type AdminSupabase, createAdminClient } from "@/lib/supabase/admin";
import type { Tables } from "@/types/database";
import { ApiError } from "./http";
import { hashApiKey, isApiKeyFormat, isPartnerKeyFormat } from "./keys";

export const API_RATE_LIMIT = { limit: 120, windowSeconds: 60 };
/** One partner key serves all its customers: a higher budget. */
export const PARTNER_RATE_LIMIT = { limit: 600, windowSeconds: 60 };
export const ACCOUNT_HEADER = "docufirma-account";

export type ApiContext = {
  admin: AdminSupabase;
  /** The DocuFirma account the request acts for. */
  userId: string;
  keyId: string;
  rateHeaders: Record<string, string>;
  /** Set when a partner key acts for one of its sub-accounts. */
  partnerId?: string;
};

export type Partner = Pick<
  Tables<"partners">,
  "id" | "name" | "return_hosts" | "webhook_url" | "webhook_secret"
>;

export type PartnerContext = {
  admin: AdminSupabase;
  partner: Partner;
  rateHeaders: Record<string, string>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bearer(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match)
    throw new ApiError(
      401,
      "missing_api_key",
      "Send your API key as `Authorization: Bearer <key>`.",
    );
  return match[1]!;
}

async function limit(key: string, budget: { limit: number; windowSeconds: number }) {
  const rl = await rateLimit(key, budget.limit, budget.windowSeconds);
  const rateHeaders = {
    "X-RateLimit-Limit": String(budget.limit),
    "X-RateLimit-Remaining": String(Math.max(0, rl.remaining)),
    "X-RateLimit-Reset": String(Math.ceil(rl.resetAt.getTime() / 1000)),
  };
  if (!rl.allowed)
    throw new ApiError(
      429,
      "rate_limited",
      "Too many requests. Slow down and retry later.",
      undefined,
      {
        ...rateHeaders,
        "Retry-After": String(Math.max(1, Math.ceil((rl.resetAt.getTime() - Date.now()) / 1000))),
      },
    );
  return rateHeaders;
}

async function findPartner(admin: AdminSupabase, key: string): Promise<Partner> {
  const { data } = await admin
    .from("partners")
    .select("id, name, return_hosts, webhook_url, webhook_secret, revoked_at")
    .eq("key_hash", hashApiKey(key))
    .maybeSingle();
  if (!data || data.revoked_at)
    throw new ApiError(401, "invalid_api_key", "The partner key is not valid or has been revoked.");
  return data;
}

async function requirePlan(
  admin: AdminSupabase,
  userId: string,
  rateHeaders: Record<string, string>,
) {
  if (!(await hasActivePlan(admin, userId)))
    throw new ApiError(
      403,
      "subscription_required",
      "The API is available with an active Pro plan.",
      undefined,
      rateHeaders,
    );
}

/**
 * Authenticates a v1 request.
 * - `df_live_…` (account key): the key must exist and not be revoked; 120 requests/minute.
 * - `df_partner_…` (partner key) + `DocuFirma-Account: <account id>`: the account must be one
 *   of the partner's sub-accounts; 600 requests/minute per partner.
 * Either way the account must have an active Pro plan.
 */
export async function authenticate(request: Request): Promise<ApiContext> {
  const key = bearer(request);
  const admin = createAdminClient();

  if (isPartnerKeyFormat(key)) {
    const partner = await findPartner(admin, key);
    const rateHeaders = await limit(`partner:${partner.id}`, PARTNER_RATE_LIMIT);
    const accountId = request.headers.get(ACCOUNT_HEADER)?.trim() ?? "";
    if (!UUID.test(accountId))
      throw new ApiError(
        400,
        "account_required",
        "Partner keys must send the `DocuFirma-Account` header with the sub-account id.",
        undefined,
        rateHeaders,
      );
    const { data: account } = await admin
      .from("profiles")
      .select("id")
      .eq("id", accountId)
      .eq("partner_id", partner.id)
      .maybeSingle();
    if (!account)
      throw new ApiError(404, "account_not_found", "Account not found.", undefined, rateHeaders);
    await requirePlan(admin, account.id, rateHeaders);
    return { admin, userId: account.id, keyId: partner.id, rateHeaders, partnerId: partner.id };
  }

  if (!isApiKeyFormat(key)) throw new ApiError(401, "invalid_api_key", "The API key is not valid.");
  const { data: row } = await admin
    .from("api_keys")
    .select("id, user_id, revoked_at, last_used_at")
    .eq("key_hash", hashApiKey(key))
    .maybeSingle();
  if (!row || row.revoked_at)
    throw new ApiError(401, "invalid_api_key", "The API key is not valid or has been revoked.");

  const rateHeaders = await limit(`api:${row.id}`, API_RATE_LIMIT);
  await requirePlan(admin, row.user_id, rateHeaders);

  // Throttled bookkeeping: at most one write per key and minute.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000)
    await admin
      .from("api_keys")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", row.id);

  return { admin, userId: row.user_id, keyId: row.id, rateHeaders };
}

/** Authenticates a partner-only request (`/api/partner/v1`). */
export async function authenticatePartner(request: Request): Promise<PartnerContext> {
  const key = bearer(request);
  if (!isPartnerKeyFormat(key))
    throw new ApiError(
      401,
      "invalid_api_key",
      "These endpoints need a partner key (`df_partner_…`).",
    );
  const admin = createAdminClient();
  const partner = await findPartner(admin, key);
  const rateHeaders = await limit(`partner:${partner.id}`, PARTNER_RATE_LIMIT);
  return { admin, partner, rateHeaders };
}
