import { partnerRoute } from "@/lib/api/handler";
import { json, readJson, validationError } from "@/lib/api/http";
import { deleteWebhook, getWebhook, setWebhook, webhookIn } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = partnerRoute(async (ctx) => json(await getWebhook(ctx)));

/** PUT — sets the URL; the signing secret is returned only when first generated. */
export const PUT = partnerRoute(async (ctx, request) => {
  const body = webhookIn.safeParse(await readJson(request));
  if (!body.success) throw validationError(body.error);
  return json(await setWebhook(ctx, body.data));
});

export const DELETE = partnerRoute(async (ctx) => json(await deleteWebhook(ctx)));
