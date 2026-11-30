import { partnerRoute } from "@/lib/api/handler";
import { json, readJson, validationError } from "@/lib/api/http";
import { autoRechargeIn, setAutoRecharge } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** PUT — automatic top-up of signatures or SMS when the balance reaches a minimum. */
export const PUT = partnerRoute<{ id: string }>(async (ctx, request, { id }) => {
  const body = autoRechargeIn.safeParse(await readJson(request));
  if (!body.success) throw validationError(body.error);
  return json(await setAutoRecharge(ctx, id, body.data));
});
