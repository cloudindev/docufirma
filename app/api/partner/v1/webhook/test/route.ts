import { partnerRoute } from "@/lib/api/handler";
import { json } from "@/lib/api/http";
import { testWebhook } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST — sends a signed `ping` event to the partner webhook. */
export const POST = partnerRoute(async (ctx) => json(await testWebhook(ctx)));
