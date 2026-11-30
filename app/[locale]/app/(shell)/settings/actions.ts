"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { generateApiKey, generateWebhookSecret } from "@/lib/api/keys";
import { assertWebhookUrl, sendTestWebhook } from "@/lib/api/webhooks";
import { hasActivePlan } from "@/lib/credits";
import { cookies } from "next/headers";
import sharp from "sharp";
import { deleteUserAccount } from "@/lib/account/delete";
import { saveAutoRechargeSettings } from "@/lib/credits/auto-recharge";
import { type ActionResult, fail, ok, zodFieldErrors } from "@/lib/actions/result";
import { authErrorKey } from "@/lib/auth/errors";
import { resetPasswordSchema } from "@/lib/auth/schemas";
import { getSessionUser } from "@/lib/auth/session";
import { redirect } from "@/lib/i18n/navigation";
import { isLocale } from "@/lib/i18n/routing";
import {
  autoRechargeSchema,
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  preferencesSchema,
  profileSchema,
} from "@/lib/profile/schemas";
import { BUCKETS, paths } from "@/lib/storage/paths";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

function revalidateApp() {
  revalidatePath("/[locale]/app", "layout");
}

export async function updateProfile(raw: unknown): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  const parsed = profileSchema.safeParse(raw);
  if (!parsed.success) return fail("validation", zodFieldErrors(parsed.error));
  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({
      first_name: parsed.data.firstName,
      last_name: parsed.data.lastName,
      company_name: parsed.data.companyName || null,
      tax_id: parsed.data.taxId || null,
    })
    .eq("id", user.id);
  if (error) return fail("generic");
  revalidateApp();
  return ok();
}

export async function updatePreferences(raw: unknown): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  const parsed = preferencesSchema.safeParse(raw);
  if (!parsed.success) return fail("validation");
  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({
      locale: parsed.data.locale,
      notify_on_view: parsed.data.notifyOnView,
      notify_on_complete: parsed.data.notifyOnComplete,
    })
    .eq("id", user.id);
  if (error) return fail("generic");
  (await cookies()).set("NEXT_LOCALE", parsed.data.locale, {
    path: "/",
    maxAge: 31536000,
    sameSite: "lax",
  });
  revalidateApp();
  return ok();
}

/** Logo: validated, normalised to a PNG (max 480×160) and stored in the private branding bucket. */
/** Saves the automatic top-up settings of one kind (signatures or SMS). */
export async function saveAutoRecharge(raw: unknown): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  const parsed = autoRechargeSchema.safeParse(raw);
  if (!parsed.success) return fail("validation", zodFieldErrors(parsed.error));
  const res = await saveAutoRechargeSettings(user.id, parsed.data);
  if (res === "invalid_pack") return fail("validation", { packSlug: "invalid" });
  if (res === "error") return fail("generic");
  revalidateApp();
  return ok();
}

export async function uploadLogo(formData: FormData): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  const file = formData.get("logo");
  if (
    !(file instanceof File) ||
    file.size === 0 ||
    file.size > LOGO_MAX_BYTES ||
    !LOGO_TYPES.includes(file.type)
  ) {
    return fail("invalid");
  }
  let png: Buffer;
  try {
    png = await sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 25_000_000 })
      .rotate()
      .resize({ width: 480, height: 160, fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer();
  } catch {
    return fail("invalid");
  }
  const admin = createAdminClient();
  const path = paths.logo(user.id);
  const { error } = await admin.storage
    .from(BUCKETS.branding)
    .upload(path, png, { contentType: "image/png", upsert: true });
  if (error) return fail("generic");
  await admin.from("profiles").update({ logo_path: path }).eq("id", user.id);
  revalidateApp();
  return ok();
}

export async function removeLogo(): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  const admin = createAdminClient();
  await admin.storage.from(BUCKETS.branding).remove([paths.logo(user.id)]);
  await admin.from("profiles").update({ logo_path: null }).eq("id", user.id);
  revalidateApp();
  return ok();
}

export async function changePassword(raw: unknown): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  const parsed = resetPasswordSchema.safeParse(raw);
  if (!parsed.success) return fail("validation", zodFieldErrors(parsed.error));
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return fail(authErrorKey(error.code, error.message));
  return ok();
}

/** GDPR erasure (see docs/LEGAL.md §5 and DECISIONS D-015). */
export async function deleteAccount(
  confirmEmail: string,
  localeRaw: string,
): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  if (confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) return fail("mismatch");
  if (!(await deleteUserAccount(createAdminClient(), user.id))) return fail("generic");
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect({ href: "/", locale: isLocale(localeRaw) ? localeRaw : "es" });
  return ok();
}

// ── Public API (D-041): keys and webhook, Pro plan only ──────────────────────

const MAX_API_KEYS = 5;
const apiKeyNameSchema = z
  .string()
  .trim()
  .min(1, "validation.required")
  .max(60, "validation.tooLong");

async function proUser() {
  const user = await getSessionUser();
  if (!user) return null;
  return (await hasActivePlan(createAdminClient(), user.id)) ? user : null;
}

/** Creates an API key and returns it once (only its hash is stored). */
export async function createApiKey(rawName: unknown): Promise<ActionResult<{ key: string }>> {
  const user = await proUser();
  if (!user) return fail("subscription_required");
  const name = apiKeyNameSchema.safeParse(rawName);
  if (!name.success) return fail("validation");
  const admin = createAdminClient();
  const { count } = await admin
    .from("api_keys")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id)
    .is("revoked_at", null);
  if ((count ?? 0) >= MAX_API_KEYS) return fail("too_many_keys");
  const { key, prefix, hash } = generateApiKey();
  const { error } = await admin
    .from("api_keys")
    .insert({ user_id: user.id, name: name.data, prefix, key_hash: hash });
  if (error) return fail("generic");
  revalidateApp();
  return ok({ key });
}

export async function revokeApiKey(id: unknown): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  if (!z.uuid().safeParse(id).success) return fail("validation");
  const { error } = await createAdminClient()
    .from("api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id as string)
    .eq("user_id", user.id)
    .is("revoked_at", null);
  if (error) return fail("generic");
  revalidateApp();
  return ok();
}

const webhookSchema = z.object({
  url: z.string().trim().max(500, "validation.tooLong"),
  enabled: z.boolean(),
});

/** Saves the webhook endpoint (a signing secret is generated the first time). */
export async function saveWebhook(raw: unknown): Promise<ActionResult> {
  const user = await proUser();
  if (!user) return fail("subscription_required");
  const parsed = webhookSchema.safeParse(raw);
  if (!parsed.success) return fail("validation");
  try {
    await assertWebhookUrl(parsed.data.url);
  } catch (e) {
    return fail("webhook_url", { url: (e as Error).message });
  }
  const admin = createAdminClient();
  const { data: existing } = await admin
    .from("webhook_endpoints")
    .select("secret")
    .eq("user_id", user.id)
    .maybeSingle();
  const { error } = await admin.from("webhook_endpoints").upsert(
    {
      user_id: user.id,
      url: parsed.data.url,
      enabled: parsed.data.enabled,
      secret: existing?.secret ?? generateWebhookSecret(),
    },
    { onConflict: "user_id" },
  );
  if (error) return fail("generic");
  revalidateApp();
  return ok();
}

export async function rotateWebhookSecret(): Promise<ActionResult> {
  const user = await proUser();
  if (!user) return fail("subscription_required");
  const { error } = await createAdminClient()
    .from("webhook_endpoints")
    .update({ secret: generateWebhookSecret() })
    .eq("user_id", user.id);
  if (error) return fail("generic");
  revalidateApp();
  return ok();
}

export async function deleteWebhook(): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return fail("unauthorized");
  await createAdminClient().from("webhook_endpoints").delete().eq("user_id", user.id);
  revalidateApp();
  return ok();
}

export async function testWebhook(): Promise<ActionResult<{ status: number | null }>> {
  const user = await proUser();
  if (!user) return fail("subscription_required");
  const res = await sendTestWebhook(user.id);
  revalidateApp();
  return res.ok ? ok({ status: res.status }) : fail("webhook_failed", { error: res.error ?? "" });
}
