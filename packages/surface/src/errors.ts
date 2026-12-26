/**
 * Typed errors with stable codes (plans/02 "Error model").
 * Lives here, below both engines, so @devicelab/full and @devicelab/lite throw and recognise the same class.
 * TODO(@devicelab/api): move to the shared error module once it exists; keep the codes.
 */
export type DeviceLabErrorCode =
  | 'EB_PROFILE_INVALID'
  | 'EB_ENGINE_UNAVAILABLE'
  | 'EB_COMPONENT_MISSING'
  | 'EB_BROWSER_LAUNCH'
  | 'EB_PROTOCOL'
  | 'EB_TIMEOUT'
  | 'EB_INTEGRITY'
  | 'EB_NETWORK';

export class DeviceLabError extends Error {
  readonly code: DeviceLabErrorCode;

  constructor(code: DeviceLabErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DeviceLabError';
    this.code = code;
  }
}
