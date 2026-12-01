import type Stripe from "stripe";

const created: Stripe.Checkout.SessionCreateParams[] = [];

vi.mock("@/lib/stripe/client", () => ({
  requireStripe: () => ({
    checkout: {
      sessions: {
        create: async (params: Stripe.Checkout.SessionCreateParams) => {
          created.push(params);
          return {
            id: "cs_test_abc123",
            url: params.ui_mode ? null : "https://checkout.stripe.com/c/pay/cs_test_abc123",
            client_secret: params.ui_mode ? "cs_test_abc123_secret_xyz" : null,
          };
        },
      },
    },
  }),
}));

vi.mock("@/lib/i18n/navigation", () => ({
  getPathname: ({ locale }: { locale: string }) => `/${locale}/app/facturacion`,
}));

const pack = {
  id: "pack-uuid",
  slug: "pack-25",
  kind: "signatures",
  credits: 25,
  stripe_price_id: "price_pack25",
  active: true,
};
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const row = table === "profiles" ? { stripe_customer_id: "cus_123" } : pack;
      const q = {
        select: () => q,
        eq: () => q,
        single: async () => ({ data: row }),
        maybeSingle: async () => ({ data: row }),
      };
      return q;
    },
  }),
}));

const { createEmbeddedCheckout, createPackCheckout } = await import("@/lib/stripe/billing");

describe("embedded checkout", () => {
  beforeEach(() => {
    created.length = 0;
    process.env.STRIPE_PRICE_PRO_MONTHLY = "price_pro";
  });

  const returnUrl = "https://app.noticrm.com/pago?session_id={CHECKOUT_SESSION_ID}";

  it("creates an embedded_page session without success/cancel URLs", async () => {
    const res = await createEmbeddedCheckout("user-1", "es", { type: "subscription" }, returnUrl);
    expect(res).toEqual({ sessionId: "cs_test_abc123", clientSecret: "cs_test_abc123_secret_xyz" });
    const params = created[0];
    expect(params).toMatchObject({
      ui_mode: "embedded_page",
      redirect_on_completion: "if_required",
      return_url: returnUrl,
      mode: "subscription",
      customer: "cus_123",
      client_reference_id: "user-1",
      metadata: { app: "docufirma", user_id: "user-1", kind: "subscription" },
    });
    expect(params).not.toHaveProperty("success_url");
    expect(params).not.toHaveProperty("cancel_url");
  });

  it("keeps the pack metadata used by the webhook", async () => {
    await createEmbeddedCheckout("user-1", "en", { type: "pack", slug: "pack-25" }, returnUrl);
    expect(created[0]).toMatchObject({
      ui_mode: "embedded_page",
      mode: "payment",
      line_items: [{ price: "price_pack25", quantity: 1 }],
      metadata: { app: "docufirma", user_id: "user-1", kind: "pack", pack_id: "pack-uuid" },
      payment_intent_data: { setup_future_usage: "off_session" },
    });
  });

  it("leaves the hosted checkout unchanged", async () => {
    const url = await createPackCheckout("user-1", "es", "pack-25", {
      successUrl: "https://noticrm.com/ok",
      cancelUrl: "https://noticrm.com/ko",
    });
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(created[0]).toMatchObject({
      success_url: "https://noticrm.com/ok",
      cancel_url: "https://noticrm.com/ko",
    });
    expect(created[0]).not.toHaveProperty("ui_mode");
    expect(created[0]).not.toHaveProperty("return_url");
  });
});
