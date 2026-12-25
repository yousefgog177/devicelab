# Permissions API and permission-state getters

Track R1 record group `permissions` (review: draft). Machine-readable records: [`permissions.json`](permissions.json). Profile fields: `permissions`.

## Summary

PermissionStatus.state is one of 'granted', 'denied', 'prompt' (PermissionState). Notification.permission and requestPermission() use NotificationPermission ('default', 'denied', 'granted'), so 'prompt' in a profile maps to 'default' there.

Sources:
- spec: https://w3c.github.io/permissions/#dom-permissionstate

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`IdleDetector.requestPermission()`](https://wicg.github.io/idle-detection/#dom-idledetector-requestpermission) | `Promise<PermissionState>` | Window | yes | enum; promise: true; enum: ["granted","denied","prompt"]; enumName: PermissionState [idl-enum] | `idle-detection/` |
| [`IdleDetector.screenState`](https://wicg.github.io/idle-detection/#dom-idledetector-screenstate) | `ScreenIdleState?` | Window, DedicatedWorker | yes | enum?; enum: ["locked","unlocked"]; enumName: ScreenIdleState [idl-enum] | `idle-detection/` |
| [`IdleDetector.start()`](https://wicg.github.io/idle-detection/#dom-idledetector-start) | `Promise<undefined>` | Window, DedicatedWorker | yes | undefined; promise: true [idl-only] | `idle-detection/` |
| [`IdleDetector.userState`](https://wicg.github.io/idle-detection/#dom-idledetector-userstate) | `UserIdleState?` | Window, DedicatedWorker | yes | enum?; enum: ["active","idle"]; enumName: UserIdleState [idl-enum] | `idle-detection/` |
| [`navigator.permissions`](https://w3c.github.io/permissions/#dom-navigator-permissions) | `Permissions` | Window, Worker | no | object; interface: Permissions [idl-only] | `permissions/` |
| [`navigator.requestMIDIAccess()`](https://webaudio.github.io/web-midi-api/#dom-navigator-requestmidiaccess) | `Promise<MIDIAccess>` | Window | yes | object; promise: true; interface: MIDIAccess [idl-only] | `webmidi/` |
| [`navigator.wakeLock`](https://w3c.github.io/screen-wake-lock/#dom-navigator-wakelock) | `WakeLock` | Window | yes | object; interface: WakeLock [idl-only] | `screen-wake-lock/` |
| [`Notification.maxActions`](https://notifications.spec.whatwg.org/#dom-notification-maxactions) | `unsigned long` | Window, Worker | no | integer; range: {"min":0,"max":4294967295} [idl-only] | `notifications/` |
| [`Notification.permission`](https://notifications.spec.whatwg.org/#dom-notification-permission) | `NotificationPermission` | Window, Worker | no | enum; enum: ["default","denied","granted"]; enumName: NotificationPermission; mapFromProfile: {"granted":"granted","denied":"denied","prompt":"default"}; derivedFrom: permissions.notifications [spec-rule] | `notifications/` |
| [`Notification.requestPermission()`](https://notifications.spec.whatwg.org/#dom-notification-requestpermission) | `Promise<NotificationPermission>` | Window | no | enum; promise: true; enum: ["default","denied","granted"]; enumName: NotificationPermission [idl-enum] | `notifications/` |
| [`Permissions.query()`](https://w3c.github.io/permissions/#dom-permissions-query) | `Promise<PermissionStatus>` | Window, Worker | no | object; promise: true; interface: PermissionStatus [idl-only] | `permissions/` |
| [`PermissionStatus.name`](https://w3c.github.io/permissions/#dom-permissionstatus-name) | `DOMString` | Window, Worker | no | string [idl-only] | `permissions/` |
| [`PermissionStatus.state`](https://w3c.github.io/permissions/#dom-permissionstatus-state) | `PermissionState` | Window, Worker | no | enum; enum: ["granted","denied","prompt"]; enumName: PermissionState; derivedFrom: permissions.<name> [spec-rule] | `permissions/` |
| [`WakeLock.request()`](https://w3c.github.io/screen-wake-lock/#dom-wakelock-request) | `Promise<WakeLockSentinel>` | Window | yes | object; promise: true; interface: WakeLockSentinel [idl-only] | `screen-wake-lock/` |

## Member-level WPT files (filename or text match)

- `IdleDetector.requestPermission()`: `idle-detection/idle-detection-detached-frame.https.html`, `idle-detection/idle-permission.tentative.https.window.js`
- `IdleDetector.screenState`: `idle-detection/basics.tentative.https.window.js`, `idle-detection/idle-permission.tentative.https.window.js`, `idle-detection/interceptor.https.html`
- `IdleDetector.start()`: `idle-detection/basics.tentative.https.window.js`, `idle-detection/idle-detection-allowed-by-permissions-policy-attribute-redirect-on-load.https.sub.html`, `idle-detection/idle-detection-allowed-by-permissions-policy-attribute.https.sub.html`, `idle-detection/idle-detection-allowed-by-permissions-policy.https.sub.html`, `idle-detection/idle-detection-default-permissions-policy.https.sub.html`, `idle-detection/idle-detection-detached-frame.https.html`, +5 more
- `IdleDetector.userState`: `idle-detection/basics.tentative.https.window.js`, `idle-detection/idle-permission.tentative.https.window.js`, `idle-detection/interceptor.https.html`, `idle-detection/page-visibility.https.html`
- `navigator.permissions`: `permissions/all-permissions.html`, `permissions/camera-pan-tilt-zoom-permissions-policy.https.sub.window.js`, `permissions/crashtests/permissions-query-worker.window.js`, `permissions/crashtests/permissions-query.any.js`, `permissions/edge-cases.https.html`, `permissions/event-model.https.html`, +9 more
- `navigator.requestMIDIAccess()`: `webmidi/idlharness.https.window.js`
- `navigator.wakeLock`: `screen-wake-lock/chrome-bug-1348019.https.html`, `screen-wake-lock/idlharness.https.window.js`, `screen-wake-lock/wakelock-active-document.https.window.js`, `screen-wake-lock/wakelock-disabled-by-permissions-policy.https.html`, `screen-wake-lock/wakelock-document-detached-while-pending.https.window.js`, `screen-wake-lock/wakelock-document-hidden.https.html`, +12 more
- `Notification.permission`: `notifications/cross-origin-nested.tentative.https.sub.html`, `notifications/cross-origin-same-site-request.tentative.https.sub.html`, `notifications/event-onerror-default-manual.https.html`, `notifications/event-onerror-denied-manual.https.html`, `notifications/permission.html`, `notifications/permissions-non-secure.html`, +5 more
- `Notification.requestPermission()`: `notifications/cross-origin-nested.tentative.https.sub.html`, `notifications/event-onerror-default-manual.https.html`, `notifications/event-onerror-denied-manual.https.html`, `notifications/permissions-non-secure.html`, `notifications/requestPermission-denied-manual.https.html`, `notifications/requestPermission-granted-manual.https.html`, +2 more
- `Permissions.query()`: `permissions/all-permissions.html`, `permissions/crashtests/permissions-query-worker.window.js`, `permissions/crashtests/permissions-query.any.js`, `permissions/edge-cases.https.html`, `permissions/event-model.https.html`, `permissions/idlharness.any.js`, +8 more
- `PermissionStatus.name`: `permissions/all-permissions.html`, `permissions/crashtests/permissions-query-worker.window.js`, `permissions/crashtests/permissions-query.any.js`, `permissions/edge-cases.https.html`, `permissions/event-model.https.html`, `permissions/idlharness.any.js`, +7 more
- `PermissionStatus.state`: `permissions/event-model.https.html`, `permissions/non-fully-active.https.html`, `permissions/permissions-cg.https.html`, `permissions/permissions-query-permissions-policy-attribute.https.sub.html`, `permissions/revocation.https.html`, `permissions/worker.https.html`
- `WakeLock.request()`: `screen-wake-lock/chrome-bug-1348019.https.html`, `screen-wake-lock/idlharness.https.window.js`, `screen-wake-lock/wakelock-active-document.https.window.js`, `screen-wake-lock/wakelock-disabled-by-permissions-policy.https.html`, `screen-wake-lock/wakelock-document-detached-while-pending.https.window.js`, `screen-wake-lock/wakelock-document-hidden.https.html`, +9 more
