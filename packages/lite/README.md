# @devicelab/lite

The lite-mode runtime: a browser environment inside Node.js driven by the same profile as full mode (plans/05). Phase L1: platform surface gated per browser version, matchMedia and stylesheet @media, Intl and Date in the profile time zone, a virtual clock, WebGL values, client hints, DOM additions jsdom lacks (moveBefore, ProcessingInstruction attributes and processing instructions in HTML), a session-scoped fetch, the same install in every iframe window, window.open with opener and postMessage, and a minimal Page API on jsdom.

Part of the [devicelab](https://github.com/yousefgog177/devicelab) monorepo. The package is not published to npm yet; build it from a checkout with `pnpm install` and `pnpm turbo run build`. It needs Node.js 24 or newer.

## Licence

Apache-2.0. See the LICENSE file.
