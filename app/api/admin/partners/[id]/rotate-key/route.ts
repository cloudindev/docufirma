import { NextResponse } from "next/server";
import { generatePartnerKey } from "@/lib/api/keys";
import { isAuthorizedCron } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Operator tool: replaces a partner's key (the old one stops working at once). */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/admin/partners/[id]/rotate-key">,
) {
  if (!isAuthorizedCron(request))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { key, prefix, hash } = generatePartnerKey();
  const { data, error } = await createAdminClient()
    .from("partners")
    .update({ key_prefix: prefix, key_hash: hash, revoked_at: null })
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error || !data) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ id, api_key: key });
}
