/**
 * Typed errors with stable codes (plans/02 "Error model"). The class lives in @devicelab/surface, which both engines
 * share, so errors thrown by the user-agent generator and by @devicelab/full are one type.
 */
export { DeviceLabError, type DeviceLabErrorCode } from '@devicelab/surface';
