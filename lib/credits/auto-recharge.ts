import "server-only";
import { dispatchAccountEvent } from "@/lib/api/webhooks";
import { sendAccountNotice } from "@/lib/email";
import { appUrl } from "@/lib/env-public";
import { getPathname } from "@/lib/i18n/navigation";
import { getStripe } from "@/lib/stripe/client";
import {
  type RechargeKind,
  type RechargeNotice,
  runAutoRecharge,
} from "@/lib/stripe/auto-recharge";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Tops up the balance if the user enabled automatic top-up and reached their minimum.
 * Never throws: call it in `after()` once signatures or SMS have been used.
 */
export async function triggerAutoRecharge(userId: string, kind: RechargeKind) {
  const admin = createAdminClient();
  const notify = async (n: RechargeNotice) => {
    const { data: profile } = await admin
      .from("profiles")
      .select("email, locale")
      .eq("id", n.userId)
      .single();
    if (!profile) return;
    const locale = profile.locale === "en" ? "en" : "es";
    const title =
      n.packLabel.kind === "sms"
        ? `${n.packLabel.credits} SMS`
        : locale === "en"
          ? `${n.packLabel.credits} signatures`
          : `${n.packLabel.credits} firmas`;
    const amount = new Intl.NumberFormat(locale === "en" ? "en-GB" : "es-ES", {
      style: "currency",
      currency: "EUR",
    }).format(n.amountCents / 100);
    await sendAccountNotice(profile.email, {
      locale,
      kind: n.kind,
      title,
      amount,
      ctaUrl: n.ctaUrl ?? appUrl(getPathname({ href: "/app/billing", locale })),
    });
  };
  try {
    const outcome = await runAutoRecharge({ stripe: getStripe(), admin, notify }, userId, kind);
    if (outcome.status === "failed")
      console.warn(`[auto-recharge] ${kind} for ${userId} failed: ${outcome.reason}`);
    if (outcome.status !== "skipped")
      await dispatchAccountEvent(userId, `auto_recharge_${outcome.status}`);
    return outcome;
  } catch (error) {
    console.error(`[auto-recharge] ${kind} for ${userId}:`, (error as Error).message);
    return { status: "failed", reason: "internal" } as const;
  }
}

/**
 * Saves the automatic top-up settings of one kind. Saving clears a previous failure so the
 * account can resume after fixing the card. Shared by Settings and the partner API.
 */
export async function saveAutoRechargeSettings(
  userId: string,
  s: { kind: RechargeKind; enabled: boolean; threshold: number; packSlug: string },
): Promise<"ok" | "invalid_pack" | "error"> {
  const admin = createAdminClient();
  const { data: pack } = await admin
    .from("credit_packs")
    .select("id")
    .eq("slug", s.packSlug)
    .eq("kind", s.kind)
    .eq("active", true)
    .maybeSingle();
  if (!pack) return "invalid_pack";
  const { error } = await admin.from("auto_recharge").upsert(
    {
      user_id: userId,
      kind: s.kind,
      enabled: s.enabled,
      threshold: s.threshold,
      pack_id: pack.id,
      last_error: null,
    },
    { onConflict: "user_id,kind" },
  );
  return error ? "error" : "ok";
}
