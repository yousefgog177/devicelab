import type { CdpCommands } from './cdp-types.js';
import type { ProtocolInfo } from './protocol.js';

const majorOf = (version: string): number | undefined => {
  const match = /^(\d+)/.exec(version);
  return match?.[1] ? Number(match[1]) : undefined;
};

/** `Browser.getVersion` -> protocol info. `product` looks like "HeadlessChrome/131.0.6778.33" or "Chrome/131...". */
export function cdpProtocolInfo(version: CdpCommands['Browser.getVersion']['result']): ProtocolInfo {
  const slash = version.product.indexOf('/');
  const browserName = slash === -1 ? version.product : version.product.slice(0, slash);
  const browserVersion = slash === -1 ? '' : version.product.slice(slash + 1);
  return {
    name: 'cdp',
    version: version.protocolVersion,
    browserName,
    browserVersion,
    major: majorOf(browserVersion),
    raw: version,
  };
}

/** `session.new` result -> protocol info (plans/13 section 3.6, BiDi). */
export function bidiProtocolInfo(result: { sessionId?: string; capabilities?: Record<string, unknown> }): ProtocolInfo {
  const capabilities = result.capabilities ?? {};
  const browserName = typeof capabilities.browserName === 'string' ? capabilities.browserName : '';
  const browserVersion = typeof capabilities.browserVersion === 'string' ? capabilities.browserVersion : '';
  return {
    name: 'bidi',
    version: browserVersion,
    browserName,
    browserVersion,
    major: majorOf(browserVersion),
    capabilities,
    raw: result,
  };
}

/**
 * Checks a session's planned commands against the command set of the negotiated version. Returns the methods the
 * set does not contain, so the orchestrator can fail before the session starts (plans/13 section 2.1).
 */
export function missingCommands(planned: Iterable<string>, available: ReadonlySet<string>): string[] {
  return [...new Set(planned)].filter((method) => !available.has(method));
}
