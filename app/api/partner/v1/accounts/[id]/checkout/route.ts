import { partnerRoute } from "@/lib/api/handler";
import { json, readJson, validationError } from "@/lib/api/http";
import { checkoutIn, createCheckout } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST — Stripe Checkout link for the Pro plan or a pack, paid by the customer. */
export const POST = partnerRoute<{ id: string }>(async (ctx, request, { id }) => {
  const body = checkoutIn.safeParse(await readJson(request));
  if (!body.success) throw validationError(body.error);
  return json(await createCheckout(ctx, id, body.data), 201);
});
