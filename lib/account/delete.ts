import "server-only";
import { cancelSubscriptionsForDeletedAccount } from "@/lib/stripe/account";
import type { AdminSupabase } from "@/lib/supabase/admin";

/**
 * Deletes an account: cancels its Stripe subscriptions, runs `delete_user_account` (signed
 * documents are kept anonymised for the legal retention period), removes the returned files
 * and the auth user. Shared by Settings and the partner API.
 */
export async function deleteUserAccount(admin: AdminSupabase, userId: string): Promise<boolean> {
  const { data: profile } = await admin
    .from("profiles")
    .select("stripe_customer_id")
    .eq("id", userId)
    .maybeSingle();
  await cancelSubscriptionsForDeletedAccount(profile?.stripe_customer_id ?? null);

  const { data, error } = await admin.rpc("delete_user_account", { p_user_id: userId });
  if (error) {
    console.error("[delete-account]", error.message);
    return false;
  }
  const files = ((data as { paths?: string[] } | null)?.paths ?? []).filter(Boolean);
  const byBucket = new Map<string, string[]>();
  for (const full of files) {
    const [bucket, ...rest] = full.split("/");
    if (!bucket || rest.length === 0) continue;
    byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), rest.join("/")]);
  }
  for (const [bucket, list] of byBucket) {
    for (let i = 0; i < list.length; i += 100)
      await admin.storage.from(bucket).remove(list.slice(i, i + 100));
  }
  await admin.auth.admin.deleteUser(userId);
  return true;
}
