import { partnerRoute } from "@/lib/api/handler";
import { json } from "@/lib/api/http";
import { getCheckout } from "@/lib/api/partner";

export const dynamic = "force-dynamic";

/** GET — status of a checkout session (open | complete | expired), e.g. after a 3-D Secure redirect. */
export const GET = partnerRoute<{ id: string; sessionId: string }>(async (ctx, _request, params) =>
  json(await getCheckout(ctx, params.id, params.sessionId)),
);
