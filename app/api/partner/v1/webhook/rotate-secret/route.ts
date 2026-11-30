import { partnerRoute } from "@/lib/api/handler";
import { json } from "@/lib/api/http";
import { rotateWebhookSecret } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = partnerRoute(async (ctx) => json(await rotateWebhookSecret(ctx)));
