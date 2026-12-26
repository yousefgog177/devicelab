# @devicelab/wpt

A first web-platform-tests runner for both engines (PLAN.md M3 "spec test runners in both engines", plans/08 "Conformance suites"): it serves a WPT checkout on 127.0.0.1, runs each testharness.js test in a lite session and in a full-mode session of the same profile, collects every subtest result from testharness.js's completion callback, and measures lite-against-full agreement (ADR 6: the same subtests pass and fail in both engines).

Part of the [devicelab](https://github.com/yousefgog177/devicelab) monorepo. The package is not published to npm yet; build it from a checkout with `pnpm install` and `pnpm turbo run build`. It needs Node.js 24 or newer.

This is not yet the plans/08 design (wptrunner with `devicelab_lite` and `devicelab_full` products, `wpt serve`, expectation metadata, retries and a flake baseline). It is the small in-repo runner that gives the first numbers; the report lists what it does not do.

## The WPT checkout

No WPT file is in this repository. The runner reads a blobless, shallow, sparse checkout under `.cache/sources/wpt/` (gitignored), pinned to the `epochs/weekly` commit research/prior-art.md uses:

```sh
mkdir -p .cache/sources/wpt && cd .cache/sources/wpt
git init -q && git remote add origin https://github.com/web-platform-tests/wpt.git
git config core.autocrlf false
git sparse-checkout init --cone
git sparse-checkout set resources dom/nodes webidl interfaces common
git fetch --depth=1 --filter=blob:none origin c154e12b61df783fb65da501f1b414c4a35db3bb
git checkout -q FETCH_HEAD
git count-objects -vH   # about 6.5 MiB in total
# the wider L1 subset (about 1 MiB more, 7.5 MiB in total)
git sparse-checkout add dom/abort dom/collections dom/events dom/lists dom/ranges dom/traversal domparsing \
  html/syntax/parsing html/syntax/parsing-html-fragments html/syntax/parsing-xml-fragments \
  html/syntax/serializing-html-fragments html/syntax/serializing-xml-fragments html/dom html/resources \
  encoding/resources encoding/streams
```

`resources/` holds testharness.js and idlharness.js, `interfaces/` the IDL files idlharness fetches, and `common/` the small shared helpers several tests load (`/common/subset-tests-by-key.js` for `dom/idlharness.window.js`, `/common/dummy.xml` and others); `html/resources/` holds `common.js`, which `html/dom/` and `html/syntax/` tests load. Cone mode also checks out the files directly under each added directory's parents (`dom/`, `html/syntax/`, `encoding/`). The legacy multi-byte encoding directories (`encoding/legacy-mb-*`, several MiB of test data) are left out. Do not run `git ls-tree -l` or other commands that read blob sizes in this blobless checkout: they download the blobs.

## Running

```sh
pnpm turbo run build --filter=@devicelab/cli
node packages/cli/dist/bin.js report wpt --executable-path "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
node packages/cli/dist/bin.js report wpt --lite-only --filter /dom/nodes/Node-
```

`devicelab report wpt [<profile>]` runs `dom/`, `domparsing/`, `encoding/`, `html/dom/`, `html/syntax/` and `webidl/` by default, those the checkout holds (`--include` changes that, `--filter` keeps tests whose id contains a string) and writes `reports/wpt/wpt-report.json`, `disagreements.json` and `README.md`. The full-mode session uses a fresh temporary user-data-dir, removed after the run.

From code:

```ts
import { openFullDriver, openLiteDriver, runWpt, buildWptReport } from '@devicelab/wpt';

const { tests, results } = await runWpt({ root: '.cache/sources/wpt', include: ['dom', 'webidl'] }, [
  () => openLiteDriver({ profile: 'example-win11-edge-rtx5070ti-1440p', cwd: process.cwd() }),
  () => openFullDriver({ profile: 'example-win11-edge-rtx5070ti-1440p', cwd: process.cwd(), executablePath }),
]);
```

## How it works

| file                                 | role                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/discover.ts`                    | Finds tests without the WPT manifest: testharness.js documents, `.any.js` and `.window.js` window scopes, variants, `long` timeouts. Skips (with the reason) what needs HTTPS, HTTP/2, `.sub.` substitution, Python handlers, testdriver.js, worker scopes or a file outside the checkout, and lists the features a test uses (`fetch`, workers, iframes, `window.open`). |
| `src/server.ts`                      | Static server on 127.0.0.1 with WPT's MIME types, `.headers` files, the `.any.html` / `.window.html` wrappers (wptserve's templates), wptserve's `WebIDLParser.js` rewrite and devicelab's `testharnessreport.js`.                                                                                                                                                        |
| `src/report-script.ts`               | The replacement `testharnessreport.js`: stores the harness status and every subtest on `self.__devicelabWpt`.                                                                                                                                                                                                                                                             |
| `src/engines.ts`                     | Lite driver (`launch(profile, { engine: 'lite' })`, page `goto` and `evaluate`) and full driver (`launch(profile, { engine: 'full' })`, CDP `Page.navigate` and `Runtime.evaluate`).                                                                                                                                                                                      |
| `src/results.ts`, `src/agreement.ts` | Status parsing, "not run" for missing features, agreement over normalised statuses, pass rates, per-directory numbers, disagreement causes.                                                                                                                                                                                                                               |
| `src/report.ts`                      | The `reports/wpt/` JSON and README.                                                                                                                                                                                                                                                                                                                                       |

A test that needs a feature an engine lacks is "not run" in that engine, not failed, and is left out of the agreement.

## Tests

`pnpm --filter @devicelab/wpt test` runs the unit tests (discovery, server, result collection, agreement maths) and a real lite session on `test/fixtures/wpt`, a tiny fake WPT tree with its own testharness.js stand-in written for these tests. `DEVICELAB_E2E=1` adds full mode on the installed Microsoft Edge (`DEVICELAB_E2E_EDGE` overrides the path): the fixture tree in both engines, and a slice of the real checkout when it exists.

## Licence

Apache-2.0. See the LICENSE file. web-platform-tests is BSD-3-Clause; none of its files are part of this package.
