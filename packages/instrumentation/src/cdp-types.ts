/**
 * Hand-written types for the CDP commands and events this package uses. The plan's generated per-milestone types
 * (plans/13 section 2.1, Version tracking) would replace these; any other method can still be sent untyped.
 */
export type TargetType =
  | 'browser'
  | 'tab'
  | 'page'
  | 'iframe'
  | 'worker'
  | 'shared_worker'
  | 'service_worker'
  | 'worklet'
  | 'shared_storage_worklet'
  | 'auction_worklet'
  | 'other'
  | (string & {});

export interface TargetInfo {
  targetId: string;
  type: TargetType;
  title: string;
  url: string;
  attached: boolean;
  openerId?: string;
  browserContextId?: string;
  subtype?: string;
}

export type TargetFilter = Array<{ type?: TargetType; exclude?: boolean }>;

type Empty = Record<string, never>;

export interface CdpCommands {
  'Browser.getVersion': {
    params: Empty;
    result: { protocolVersion: string; product: string; revision: string; userAgent: string; jsVersion: string };
  };
  'Browser.close': { params: Empty; result: Empty };
  'Target.setAutoAttach': {
    params: { autoAttach: boolean; waitForDebuggerOnStart: boolean; flatten?: boolean; filter?: TargetFilter };
    result: Empty;
  };
  'Target.setDiscoverTargets': { params: { discover: boolean; filter?: TargetFilter }; result: Empty };
  'Target.getTargets': { params: { filter?: TargetFilter }; result: { targetInfos: TargetInfo[] } };
  'Target.attachToTarget': { params: { targetId: string; flatten?: boolean }; result: { sessionId: string } };
  'Target.detachFromTarget': { params: { sessionId: string }; result: Empty };
  'Target.createTarget': {
    params: { url: string; browserContextId?: string; newWindow?: boolean; background?: boolean };
    result: { targetId: string };
  };
  'Target.createBrowserContext': {
    params: { disposeOnDetach?: boolean; proxyServer?: string; proxyBypassList?: string };
    result: { browserContextId: string };
  };
  'Target.disposeBrowserContext': { params: { browserContextId: string }; result: Empty };
  'Target.closeTarget': { params: { targetId: string }; result: { success: boolean } };
  'Runtime.runIfWaitingForDebugger': { params: Empty; result: Empty };
  'Runtime.enable': { params: Empty; result: Empty };
  'Runtime.evaluate': {
    params: { expression: string; contextId?: number; returnByValue?: boolean; awaitPromise?: boolean };
    result: { result: { type: string; value?: unknown }; exceptionDetails?: { text: string } };
  };
  'Page.enable': { params: Empty; result: Empty };
  'Page.navigate': { params: { url: string; frameId?: string }; result: { frameId: string; errorText?: string } };
  'Page.addScriptToEvaluateOnNewDocument': {
    params: { source: string; worldName?: string; runImmediately?: boolean };
    result: { identifier: string };
  };
  'Page.createIsolatedWorld': {
    params: { frameId: string; worldName?: string; grantUniveralAccess?: boolean };
    result: { executionContextId: number };
  };
  'Emulation.setDeviceMetricsOverride': {
    params: { width: number; height: number; deviceScaleFactor: number; mobile: boolean; screenOrientation?: object };
    result: Empty;
  };
  'Emulation.setUserAgentOverride': {
    params: { userAgent: string; acceptLanguage?: string; platform?: string; userAgentMetadata?: object };
    result: Empty;
  };
  'Emulation.setTimezoneOverride': { params: { timezoneId: string }; result: Empty };
  'Emulation.setLocaleOverride': { params: { locale?: string }; result: Empty };
  'Emulation.setTouchEmulationEnabled': { params: { enabled: boolean; maxTouchPoints?: number }; result: Empty };
  'Emulation.setIdleOverride': { params: { isUserActive: boolean; isScreenUnlocked: boolean }; result: Empty };
}

export interface CdpEvents {
  'Target.attachedToTarget': { sessionId: string; targetInfo: TargetInfo; waitingForDebugger: boolean };
  'Target.detachedFromTarget': { sessionId: string; targetId?: string };
  'Target.targetCreated': { targetInfo: TargetInfo };
  'Target.targetDestroyed': { targetId: string };
  'Target.targetInfoChanged': { targetInfo: TargetInfo };
  'Target.targetCrashed': { targetId: string; status: string; errorCode: number };
  'Inspector.targetCrashed': Record<string, never>;
  'Inspector.detached': { reason: string };
  'Page.lifecycleEvent': { frameId: string; loaderId: string; name: string; timestamp: number };
}

export type CdpParams<M extends string> = M extends keyof CdpCommands ? CdpCommands[M]['params'] : object;
export type CdpResult<M extends string> = M extends keyof CdpCommands ? CdpCommands[M]['result'] : unknown;
export type CdpEventParams<E extends string> = E extends keyof CdpEvents ? CdpEvents[E] : unknown;
