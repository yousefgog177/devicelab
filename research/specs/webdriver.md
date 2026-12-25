# navigator.webdriver

Track R1 record group `webdriver` (review: draft). Machine-readable records: [`webdriver.json`](webdriver.json). Profile fields: `automation.protocol`, `automation.sessionBehaviour`.

## Summary

navigator.webdriver returns the webdriver-active flag (true when the UA is under remote control). The mixin is included only in Navigator, and the spec notes it should not be exposed on WorkerNavigator. devicelab profiles keep it false in every realm (plans/03 section 1.15).

Sources:
- spec: https://w3c.github.io/webdriver/#interface (section 4)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.webdriver`](https://w3c.github.io/webdriver/#dom-navigatorautomationinformation-webdriver) | `boolean` | Window | no | boolean; equals: webdriver-active flag; devicelabTarget: false; notOnWorkerNavigator: true [spec-rule] | `webdriver/` |
