/** The browser answered a command with an error. */
export class ProtocolError extends Error {
  override readonly name = 'ProtocolError';
  constructor(
    readonly method: string,
    message: string,
    readonly code?: number | string,
    readonly data?: unknown,
  ) {
    super(`${method}: ${message}`);
  }
}

/** A command got no response within its budget (plans/13 section 3.2). */
export class ProtocolTimeoutError extends Error {
  override readonly name = 'ProtocolTimeoutError';
  constructor(
    readonly method: string,
    readonly timeoutMs: number,
    readonly sessionId?: string,
  ) {
    super(`${method} timed out after ${timeoutMs} ms${sessionId ? ` (session ${sessionId})` : ''}`);
  }
}

/** The connection (or the target's session) closed before the response arrived. */
export class ConnectionClosedError extends Error {
  override readonly name = 'ConnectionClosedError';
  constructor(
    readonly method: string,
    readonly reason: string,
  ) {
    super(`${method}: ${reason}`);
  }
}
