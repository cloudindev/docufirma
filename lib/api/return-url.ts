import { ApiError } from "./http";

/** Stripe replaces this literal marker; URL normalisation would percent-encode its braces. */
const SESSION_MARKER = "{CHECKOUT_SESSION_ID}";

/**
 * Checkout / portal return URLs must belong to the partner (its registered hosts or their
 * subdomains) and use HTTPS: no open redirects through DocuFirma's payment pages.
 */
export function assertReturnUrl(raw: string, hosts: string[], field: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError(422, "invalid_return_url", `\`${field}\` is not a valid URL.`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const devLocal = local && process.env.WEBHOOK_ALLOW_PRIVATE === "1";
  if (url.protocol !== "https:" && !devLocal)
    throw new ApiError(422, "invalid_return_url", `\`${field}\` must use https.`);
  const host = url.hostname.toLowerCase();
  const allowed = devLocal || hosts.some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed)
    throw new ApiError(
      422,
      "invalid_return_url",
      `\`${field}\` must point to one of your registered domains (${hosts.join(", ")}).`,
    );
  return url.toString().replaceAll(encodeURI(SESSION_MARKER), SESSION_MARKER);
}
