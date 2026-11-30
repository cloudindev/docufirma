import { partnerRoute } from "@/lib/api/handler";
import { json, readJson, validationError } from "@/lib/api/http";
import { deleteAccount, getAccount, updateAccount, updateAccountIn } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type P = { id: string };

export const GET = partnerRoute<P>(async (ctx, _req, { id }) => json(await getAccount(ctx, id)));

export const PATCH = partnerRoute<P>(async (ctx, request, { id }) => {
  const body = updateAccountIn.safeParse(await readJson(request));
  if (!body.success) throw validationError(body.error);
  return json(await updateAccount(ctx, id, body.data));
});

/** DELETE — deactivates the module: cancels the plan and erases the account's data. */
export const DELETE = partnerRoute<P>(async (ctx, _req, { id }) =>
  json(await deleteAccount(ctx, id)),
);
