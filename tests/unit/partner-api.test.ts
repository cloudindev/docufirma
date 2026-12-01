import { generatePartnerKey, isApiKeyFormat, isPartnerKeyFormat } from "@/lib/api/keys";
import { assertReturnUrl } from "@/lib/api/return-url";
import { matchingPublishableKey } from "@/lib/stripe/publishable-key";

describe("partner keys", () => {
  it("are distinct from account keys", () => {
    const { key, prefix, hash } = generatePartnerKey();
    expect(isPartnerKeyFormat(key)).toBe(true);
    expect(isApiKeyFormat(key)).toBe(false);
    expect(prefix).toBe(key.slice(0, 15));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(isPartnerKeyFormat(`df_live_${"a".repeat(32)}`)).toBe(false);
  });
});

describe("checkout return URLs", () => {
  const hosts = ["noticrm.com"];
  const prev = process.env.WEBHOOK_ALLOW_PRIVATE;
  beforeEach(() => {
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
  });
  afterAll(() => {
    if (prev === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
    else process.env.WEBHOOK_ALLOW_PRIVATE = prev;
  });

  it.each(["https://noticrm.com/facturacion?ok=1", "https://app.noticrm.com/modulos/docufirma"])(
    "accepts the partner's domains: %s",
    (url) => {
      expect(assertReturnUrl(url, hosts, "success_url")).toBe(new URL(url).toString());
    },
  );

  it.each([
    "https://evil.example/ok",
    "https://noticrm.com.evil.example/ok",
    "https://evilnoticrm.com/ok",
    "http://noticrm.com/ok",
    "javascript:alert(1)",
    "not a url",
  ])("rejects %s", (url) => {
    expect(() => assertReturnUrl(url, hosts, "success_url")).toThrow();
  });

  it("keeps Stripe's {CHECKOUT_SESSION_ID} marker literally", () => {
    expect(
      assertReturnUrl(
        "https://app.noticrm.com/pago/{CHECKOUT_SESSION_ID}?s={CHECKOUT_SESSION_ID}",
        hosts,
        "return_url",
      ),
    ).toBe("https://app.noticrm.com/pago/{CHECKOUT_SESSION_ID}?s={CHECKOUT_SESSION_ID}");
  });

  it("allows localhost only in development and tests", () => {
    expect(() => assertReturnUrl("http://localhost:3001/ok", hosts, "success_url")).toThrow();
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    expect(assertReturnUrl("http://localhost:3001/ok", hosts, "success_url")).toBe(
      "http://localhost:3001/ok",
    );
  });
});

describe("publishable key for embedded checkout", () => {
  const pkLive = "pk_live_51Abc";
  const pkTest = "pk_test_51Abc";
  it("must match the mode of the secret key", () => {
    expect(matchingPublishableKey("sk_live_51Abc", pkLive)).toBe(pkLive);
    expect(matchingPublishableKey("rk_live_51Abc", ` ${pkLive} `)).toBe(pkLive);
    expect(matchingPublishableKey("sk_test_51Abc", pkTest)).toBe(pkTest);
    expect(matchingPublishableKey("sk_live_51Abc", pkTest)).toBeNull();
    expect(matchingPublishableKey("sk_test_51Abc", pkLive)).toBeNull();
  });
  it("is null when a key is missing or malformed", () => {
    expect(matchingPublishableKey(undefined, pkLive)).toBeNull();
    expect(matchingPublishableKey("sk_live_51Abc", undefined)).toBeNull();
    expect(matchingPublishableKey("sk_live_51Abc", "sk_live_51Abc")).toBeNull();
    expect(matchingPublishableKey("whatever", pkLive)).toBeNull();
  });
});
