import { partnerRoute } from "@/lib/api/handler";
import { json, readJson, validationError } from "@/lib/api/http";
import { createBillingPortal, portalIn } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST — Stripe billing portal link (card, invoices, cancel the plan). */
export const POST = partnerRoute<{ id: string }>(async (ctx, request, { id }) => {
  const body = portalIn.safeParse(await readJson(request));
  if (!body.success) throw validationError(body.error);
  return json(await createBillingPortal(ctx, id, body.data), 201);
});
