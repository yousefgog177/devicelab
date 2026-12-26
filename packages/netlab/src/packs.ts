/**
 * Scenario packs (plans/11 section 11.9): named groups of built-in scenarios for one compatibility question, run with
 * `devicelab netlab run --pack <name>`. A scenario may sit in several packs; `all` holds every built-in scenario.
 */
import type { Scenario } from './scenario.js';
import { builtinScenarios } from './scenarios.js';

export interface ScenarioPack {
  readonly id: string;
  readonly description: string;
  /** Scenario ids, in run order. */
  readonly scenarios: readonly string[];
}

const ids = (prefix: string) => builtinScenarios.filter((s) => s.id.startsWith(prefix)).map((s) => s.id);

export const scenarioPacks: readonly ScenarioPack[] = [
  {
    id: 'tls-basics',
    description: 'TLS versions and ALPN: TLS 1.2-only, ALPN negotiation, h2-only, no ALPN',
    scenarios: ['tls12-only', 'alpn-negotiation', 'h2-only', 'no-alpn'],
  },
  {
    id: 'certificates',
    description: 'Certificate validation: name mismatch, expired, not yet valid, untrusted leaf and chain',
    scenarios: ['cert-name-mismatch', 'expired-leaf', 'not-yet-valid-leaf', 'untrusted-leaf', 'untrusted-chain'],
  },
  { id: 'mtls', description: 'Client certificates and mutual TLS', scenarios: ['mutual-tls'] },
  {
    id: 'faults',
    description: 'Servers misbehaving at the socket, HTTP/1.1, HTTP/2 and TLS level',
    scenarios: ids('fault-'),
  },
  {
    id: 'http2',
    description: 'HTTP/2 specifics: h2-only ALPN, GOAWAY and RST_STREAM faults',
    scenarios: ['h2-only', 'fault-h2-goaway', 'fault-h2-rst-stream'],
  },
  {
    id: 'shaping',
    description: 'Socket shaping (RTT, rate, loss-like stalls) and CDP throttling for comparison',
    scenarios: ids('shaping-'),
  },
  { id: 'all', description: 'Every built-in scenario', scenarios: builtinScenarios.map((s) => s.id) },
];

/** The scenarios of a pack, or undefined for an unknown pack id. */
export function packScenarios(id: string): Scenario[] | undefined {
  const pack = scenarioPacks.find((p) => p.id === id);
  if (!pack) return undefined;
  return pack.scenarios.map((sid) => {
    const scenario = builtinScenarios.find((s) => s.id === sid);
    if (!scenario) throw new Error(`netlab: pack ${id} names unknown scenario ${sid}`);
    return scenario;
  });
}
