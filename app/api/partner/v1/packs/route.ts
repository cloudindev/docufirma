import { partnerRoute } from "@/lib/api/handler";
import { json } from "@/lib/api/http";
import { listPacks } from "@/lib/api/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET — signature and SMS packs on sale (prices include VAT). */
export const GET = partnerRoute(async (ctx) => json(await listPacks(ctx)));
