type Mode = "live" | "test";

const secretMode = (key: string): Mode | null =>
  /^(sk|rk)_live_/.test(key) ? "live" : /^(sk|rk)_test_/.test(key) ? "test" : null;
const publishableMode = (key: string): Mode | null =>
  key.startsWith("pk_live_") ? "live" : key.startsWith("pk_test_") ? "test" : null;

/**
 * Embedded Checkout is mounted in the browser with a publishable key, which must belong to the
 * same Stripe account and mode as the secret key that created the session. Returns the key, or
 * null when it is missing or its mode (live/test) does not match the secret key.
 */
export function matchingPublishableKey(
  secretKey: string | undefined,
  publishableKey: string | undefined,
): string | null {
  const sk = secretKey?.trim();
  const pk = publishableKey?.trim();
  if (!sk || !pk) return null;
  const mode = secretMode(sk);
  return mode && publishableMode(pk) === mode ? pk : null;
}

/** STRIPE_PUBLISHABLE_KEY (runtime) or NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY, checked against STRIPE_SECRET_KEY. */
export function stripePublishableKey(): string | null {
  return matchingPublishableKey(
    process.env.STRIPE_SECRET_KEY,
    process.env.STRIPE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  );
}
