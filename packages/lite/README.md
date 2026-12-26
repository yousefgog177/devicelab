# @devicelab/lite

The lite-mode runtime: a browser environment inside Node.js driven by the same profile as full mode (plans/05). Phase L1: platform surface gated per browser version, matchMedia and stylesheet @media, Intl and Date in the profile time zone, a virtual clock, WebGL values, client hints, DOM additions jsdom lacks (moveBefore, ProcessingInstruction attributes and processing instructions in HTML, setHTMLUnsafe, getHTML and Document.parseHTMLUnsafe), the Encoding Standard interfaces corrected (window-realm TextDecoder and TextEncoder, TextDecoderStream and TextEncoderStream on Node.js streams, document encoding sniffing), a session-scoped fetch, the same install in every iframe window, window.open with opener and postMessage, and a minimal Page API on jsdom.

## Intl data

Formatting uses Node's ICU. `Intl.supportedValuesOf` and each Intl constructor's `supportedLocalesOf` answer from data measured in a real browser release (research/intl/, bundled as `data/intl.json` by `node scripts/generate-intl-data.mjs`):

- Edge at the measured major (159): every answer comes from the measurement.
- Chrome, Chromium and Brave at Chromium 159: the answers whose ICU data is byte-identical in Chromium's own icudtl.dat. `Intl.Collator.supportedLocalesOf` and `Intl.supportedValuesOf('collation')` keep Node's answer, because Edge's data file carries more collation locales.
- Firefox, Safari and other milestones: Node's answers throughout.

The session report's `locale` entry says which case applies. Locale negotiation inside the constructors (`resolvedOptions().locale`) still uses Node's ICU. Node's ICU has about twice as many locales as Chromium's (research/intl/edge-159/node-comparison.json).

Part of the [devicelab](https://github.com/yousefgog177/devicelab) monorepo. The package is not published to npm yet; build it from a checkout with `pnpm install` and `pnpm turbo run build`. It needs Node.js 24 or newer.

## Licence

Apache-2.0. See the LICENSE file.
