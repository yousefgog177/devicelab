import type { SendOptions } from './connection.js';

/** What negotiation found; stored in the report (plans/13 section 3.6). */
export interface ProtocolInfo {
  name: 'cdp' | 'bidi';
  /** CDP protocol version ("1.3") or the BiDi browser version. */
  version: string;
  browserName: string;
  browserVersion: string;
  /** Chromium milestone or browser major version, used to pick the generated command set. */
  major: number | undefined;
  capabilities?: Record<string, unknown>;
  raw: unknown;
}

/** The surface shared by the CDP and BiDi clients. */
export interface ProtocolClient {
  readonly protocol: 'cdp' | 'bidi';
  send(method: string, params?: object, options?: SendOptions): Promise<unknown>;
  on(event: string, handler: (params: unknown) => void): () => void;
  negotiate(): Promise<ProtocolInfo>;
  close(): void;
}
