import { NextResponse } from "next/server";
import { z } from "zod";
import { generatePartnerKey } from "@/lib/api/keys";
import { isAuthorizedCron } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const hostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)([a-z0-9-]+\.)+[a-z]{2,}$|^localhost$/, "invalid host");

const bodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  return_hosts: z.array(hostSchema).min(1).max(20),
});

/**
 * Operator tool: registers a partner platform (e.g. noticrm) and returns its key once.
 *   curl -X POST https://docufirma.es/api/admin/partners \
 *     -H "Authorization: Bearer $CRON_SECRET" -H "content-type: application/json" \
 *     -d '{"name":"noticrm","return_hosts":["noticrm.com"]}'
 */
export async function POST(request: Request) {
  if (!isAuthorizedCron(request))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!body.success)
    return NextResponse.json({ error: "validation", issues: body.error.issues }, { status: 422 });
  const { key, prefix, hash } = generatePartnerKey();
  const { data, error } = await createAdminClient()
    .from("partners")
    .insert({
      name: body.data.name,
      key_prefix: prefix,
      key_hash: hash,
      return_hosts: body.data.return_hosts,
    })
    .select("id, name, return_hosts")
    .single();
  if (error || !data) return NextResponse.json({ error: error?.message }, { status: 500 });
  return NextResponse.json({ ...data, api_key: key }, { status: 201 });
}

/** Lists partners (never their keys). */
export async function GET(request: Request) {
  if (!isAuthorizedCron(request))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { data } = await createAdminClient()
    .from("partners")
    .select("id, name, key_prefix, return_hosts, webhook_url, created_at, revoked_at")
    .order("created_at");
  return NextResponse.json({ data: data ?? [] });
}
