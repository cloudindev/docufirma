import { partnerRoute } from "@/lib/api/handler";
import { json, readJson, validationError } from "@/lib/api/http";
import { createAccount, createAccountIn, listAccounts, listAccountsQuery } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/partner/v1/accounts?external_id=&limit=&starting_after= */
export const GET = partnerRoute(async (ctx, request) => {
  const q = listAccountsQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!q.success) throw validationError(q.error);
  return json(await listAccounts(ctx, q.data));
});

/** POST /api/partner/v1/accounts — activates the module for a CRM customer (idempotent). */
export const POST = partnerRoute(async (ctx, request) => {
  const body = createAccountIn.safeParse(await readJson(request));
  if (!body.success) throw validationError(body.error);
  const { created, account } = await createAccount(ctx, body.data);
  return json(account, created ? 201 : 200);
});
