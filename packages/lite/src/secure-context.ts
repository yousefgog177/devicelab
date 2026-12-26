/**
 * Secure contexts for a top-level document (https://w3c.github.io/webappsec-secure-contexts/): a window is a secure
 * context when its creation URL is potentially trustworthy. Lite pages are top-level documents (no iframes in L1),
 * so the ancestor check does not apply.
 */

const LOOPBACK_V4 = /^127(\.\d{1,3}){3}$/;

/** "Is url potentially trustworthy?", plus the profile's `network.trust.treatAsSecure` origins. */
export function isPotentiallyTrustworthy(url: string, treatAsSecure: readonly string[] = []): boolean {
  if (url === 'about:blank' || url === 'about:srcdoc') return true;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol === 'data:') return false;
  if (u.protocol === 'https:' || u.protocol === 'wss:' || u.protocol === 'file:') return true;
  if (u.protocol === 'http:' || u.protocol === 'ws:') {
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (LOOPBACK_V4.test(host) || host === '[::1]') return true;
  }
  const origin = u.origin;
  return treatAsSecure.some((o) => {
    try {
      return new URL(o).origin === origin;
    } catch {
      return o === origin;
    }
  });
}
