import "server-only";
import { getCredits, getSmsBalance } from "@/lib/credits";
import type { AdminSupabase } from "@/lib/supabase/admin";

const LIVE = ["active", "trialing", "past_due"];

/** Public view of a DocuFirma account for partner platforms. */
export async function serializeAccount(admin: AdminSupabase, userId: string) {
  const [{ data: p }, { data: subs }, credits, sms, { data: recharge }, { data: packs }] =
    await Promise.all([
      admin
        .from("profiles")
        .select(
          "id, email, first_name, last_name, company_name, tax_id, locale, partner_external_id, created_at",
        )
        .eq("id", userId)
        .maybeSingle(),
      admin
        .from("subscriptions")
        .select("status, current_period_end, cancel_at_period_end")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(1),
      getCredits(admin, userId).catch(() => ({ total: 0, reserved: 0 })),
      getSmsBalance(admin, userId).catch(() => 0),
      admin.from("auto_recharge").select("kind, enabled, threshold, pack_id").eq("user_id", userId),
      admin.from("credit_packs").select("id, slug"),
    ]);
  if (!p) return null;
  const sub = subs?.[0];
  const slug = new Map((packs ?? []).map((x) => [x.id, x.slug]));
  const recharge_ = (kind: "signatures" | "sms") => {
    const r = (recharge ?? []).find((x) => x.kind === kind);
    return {
      enabled: r?.enabled ?? false,
      threshold: r?.threshold ?? null,
      pack: r?.pack_id ? (slug.get(r.pack_id) ?? null) : null,
    };
  };
  return {
    id: p.id,
    object: "account" as const,
    external_id: p.partner_external_id,
    email: p.email,
    first_name: p.first_name,
    last_name: p.last_name,
    company_name: p.company_name,
    tax_id: p.tax_id,
    locale: p.locale,
    created_at: p.created_at,
    plan: {
      name: "pro",
      active: Boolean(sub && LIVE.includes(sub.status)),
      status: sub?.status ?? null,
      current_period_end: sub?.current_period_end ?? null,
      cancel_at_period_end: sub?.cancel_at_period_end ?? false,
    },
    signatures: { available: credits.total, reserved: credits.reserved },
    sms: { available: sms },
    auto_recharge: { signatures: recharge_("signatures"), sms: recharge_("sms") },
  };
}

export type SerializedAccount = NonNullable<Awaited<ReturnType<typeof serializeAccount>>>;
