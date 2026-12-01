import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { activatePro, uniqueEmail } from "./helpers/auth";

/**
 * Partner platform (a CRM such as noticrm): registers with the operator endpoint, creates a
 * sub-account per customer, sends envelopes on their behalf and receives webhooks.
 * Needs CRON_SECRET and WEBHOOK_ALLOW_PRIVATE=1 (local receiver over http).
 */
type Received = { body: string; signature: string; event: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any -- test payloads

test.describe("partner API", () => {
  test.skip(
    !process.env.E2E_WITH_BACKEND || !process.env.CRON_SECRET,
    "requires backend + CRON_SECRET",
  );
  test.skip(({ isMobile }) => isMobile, "desktop only");

  let server: Server;
  const received: Received[] = [];
  let hookUrl = "";

  test.beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({
          body,
          signature: String(req.headers["docufirma-signature"] ?? ""),
          event: JSON.parse(body),
        });
        res.writeHead(200).end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/partner-hook`;
  });
  test.afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const waitFor = async (pred: (r: Received) => boolean) => {
    await expect.poll(() => received.some(pred), { timeout: 20_000 }).toBe(true);
    return received.find(pred)!;
  };

  const registerPartner = async (request: APIRequestContext, name: string) => {
    const res = await request.post("/api/admin/partners", {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
      data: { name, return_hosts: ["noticrm.com"] },
    });
    expect(res.status()).toBe(201);
    return (await res.json()) as { id: string; api_key: string };
  };

  const client = (request: APIRequestContext, key: string, account?: string) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
    if (account) headers["DocuFirma-Account"] = account;
    return {
      get: (p: string) => request.get(p, { headers }),
      post: (p: string, data?: unknown) => request.post(p, { headers, data }),
      put: (p: string, data: unknown) => request.put(p, { headers, data }),
      patch: (p: string, data: unknown) => request.patch(p, { headers, data }),
      delete: (p: string) => request.delete(p, { headers }),
    };
  };

  test("sub-accounts, billing links, acting on behalf and webhooks", async ({ request }) => {
    const ts = Date.now();
    // Operator registers the platform; its key is shown once.
    expect((await request.post("/api/admin/partners", { data: {} })).status()).toBe(401);
    const partner = await registerPartner(request, `noticrm-e2e-${ts}`);
    expect(partner.api_key).toMatch(/^df_partner_[A-Za-z0-9_-]{32}$/);
    const crm = client(request, partner.api_key);

    // Account keys are not accepted on partner routes.
    expect(
      (await client(request, `df_live_${"x".repeat(32)}`).get("/api/partner/v1/packs")).status(),
    ).toBe(401);

    // Webhook + signed ping.
    const hook = await (await crm.put("/api/partner/v1/webhook", { url: hookUrl })).json();
    expect(hook.secret).toMatch(/^dfwh_/);
    expect(await (await crm.post("/api/partner/v1/webhook/test")).json()).toMatchObject({
      delivered: true,
    });
    const ping = await waitFor((r) => r.event.type === "ping");
    const { t, v1 } = Object.fromEntries(ping.signature.split(",").map((p) => p.split("=")));
    expect(createHmac("sha256", hook.secret).update(`${t}.${ping.body}`).digest("hex")).toBe(v1);

    // Catalog.
    const packs = await (await crm.get("/api/partner/v1/packs")).json();
    expect(packs.data.map((p: { slug: string }) => p.slug)).toEqual(
      expect.arrayContaining(["pack-25", "sms-100"]),
    );

    // Module activated by a CRM customer → sub-account (idempotent per external id).
    const externalId = `tenant-${ts}`;
    const email = uniqueEmail("crm-tenant");
    const payload = {
      external_id: externalId,
      email,
      first_name: "Marta",
      last_name: "Ruiz",
      company_name: "Reformas Ruiz SL",
      tax_id: "b12345678",
    };
    const created = await crm.post("/api/partner/v1/accounts", payload);
    expect(created.status()).toBe(201);
    const account = await created.json();
    expect(account).toMatchObject({
      object: "account",
      external_id: externalId,
      email,
      company_name: "Reformas Ruiz SL",
      tax_id: "B12345678",
      plan: { active: false },
      signatures: { available: 5, reserved: 0 },
      sms: { available: 0 },
    });
    const again = await crm.post("/api/partner/v1/accounts", payload);
    expect(again.status()).toBe(200);
    expect((await again.json()).id).toBe(account.id);
    const dup = await crm.post("/api/partner/v1/accounts", {
      ...payload,
      external_id: `${externalId}-b`,
    });
    expect(dup.status()).toBe(409);
    expect((await dup.json()).error.code).toBe("email_in_use");

    const found = await (
      await crm.get(`/api/partner/v1/accounts?external_id=${externalId}`)
    ).json();
    expect(found.data).toHaveLength(1);
    const patched = await crm.patch(`/api/partner/v1/accounts/${account.id}`, {
      company_name: "Ruiz Reformas",
    });
    expect((await patched.json()).company_name).toBe("Ruiz Reformas");

    // Billing links only return to the partner's own domains.
    const evil = await crm.post(`/api/partner/v1/accounts/${account.id}/checkout`, {
      type: "subscription",
      success_url: "https://evil.example/ok",
      cancel_url: "https://noticrm.com/cancel",
    });
    expect(evil.status()).toBe(422);
    expect((await evil.json()).error.code).toBe("invalid_return_url");
    // Embedded checkout: return_url required and on the partner's domains, no hosted URLs needed.
    const checkoutPath = `/api/partner/v1/accounts/${account.id}/checkout`;
    const noReturn = await crm.post(checkoutPath, { type: "subscription", ui_mode: "embedded" });
    expect(noReturn.status()).toBe(422);
    expect((await noReturn.json()).error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "return_url" })]),
    );
    const evilReturn = await crm.post(checkoutPath, {
      type: "pack",
      pack: "pack-25",
      ui_mode: "embedded",
      return_url: "https://evil.example/{CHECKOUT_SESSION_ID}",
    });
    expect((await evilReturn.json()).error.code).toBe("invalid_return_url");
    const hostedMissing = await crm.post(checkoutPath, { type: "subscription" });
    expect(hostedMissing.status()).toBe(422);
    if (!process.env.STRIPE_PUBLISHABLE_KEY && !process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY) {
      // Without a publishable key the embedded mode is refused before creating anything.
      const unconfigured = await crm.post(checkoutPath, {
        type: "subscription",
        ui_mode: "embedded",
        return_url: "https://app.noticrm.com/pago?session_id={CHECKOUT_SESSION_ID}",
      });
      expect(unconfigured.status()).toBe(503);
      expect((await unconfigured.json()).error.code).toBe("payments_unavailable");
    }
    expect((await crm.get(`${checkoutPath}/not-a-session`)).status()).toBe(404);

    const portal = await crm.post(`/api/partner/v1/accounts/${account.id}/billing-portal`, {
      return_url: "http://noticrm.com/back",
    });
    expect(portal.status()).toBe(422);

    // Automatic top-up configured from the CRM.
    const recharge = await crm.put(`/api/partner/v1/accounts/${account.id}/auto-recharge`, {
      kind: "sms",
      enabled: true,
      threshold: 5,
      pack: "sms-100",
    });
    expect((await recharge.json()).auto_recharge.sms).toEqual({
      enabled: true,
      threshold: 5,
      pack: "sms-100",
    });
    const wrongPack = await crm.put(`/api/partner/v1/accounts/${account.id}/auto-recharge`, {
      kind: "sms",
      enabled: true,
      threshold: 5,
      pack: "pack-25",
    });
    expect(wrongPack.status()).toBe(422);

    // Acting on behalf: header required, Pro plan required.
    expect((await crm.get("/api/v1/account")).status()).toBe(400);
    const asTenant = client(request, partner.api_key, account.id);
    const noPlan = await asTenant.get("/api/v1/account");
    expect(noPlan.status()).toBe(403);
    expect((await noPlan.json()).error.code).toBe("subscription_required");

    await activatePro(email);
    const me = await (await asTenant.get("/api/v1/account")).json();
    expect(me).toMatchObject({ email, plan: { active: true } });

    // Send a quote for signature with the CRM's reference.
    const sent = await asTenant.post("/api/v1/envelopes", {
      title: "Presupuesto Q-2026-0042",
      metadata: { quote_id: "Q-2026-0042", crm: "noticrm" },
      signers: [{ first_name: "Pablo", last_name: "Cliente", email: uniqueEmail("quote-signer") }],
      documents: [
        {
          name: "presupuesto.pdf",
          content_base64: readFileSync("tests/fixtures/contrato.pdf").toString("base64"),
        },
      ],
      send: true,
    });
    expect(sent.status()).toBe(201);
    const envelope = await sent.json();
    expect(envelope).toMatchObject({
      status: "sent",
      metadata: { quote_id: "Q-2026-0042", crm: "noticrm" },
    });
    const evt = await waitFor(
      (r) => r.event.type === "envelope.sent" && r.event.data.envelope.id === envelope.id,
    );
    expect(evt.event.account).toEqual({ id: account.id, external_id: externalId });
    expect(evt.event.data.envelope.metadata.quote_id).toBe("Q-2026-0042");

    // Other partners can never reach this customer.
    const other = await registerPartner(request, `other-e2e-${ts}`);
    expect((await client(request, other.api_key, account.id).get("/api/v1/account")).status()).toBe(
      404,
    );
    expect(
      (await client(request, other.api_key).get(`/api/partner/v1/accounts/${account.id}`)).status(),
    ).toBe(404);

    // Module deactivated: the account is erased.
    expect((await crm.delete(`/api/partner/v1/accounts/${account.id}`)).status()).toBe(200);
    expect((await crm.get(`/api/partner/v1/accounts/${account.id}`)).status()).toBe(404);
    expect((await asTenant.get("/api/v1/account")).status()).toBe(404);
  });
});
