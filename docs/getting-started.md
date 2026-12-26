# Getting started

> devicelab is not ready for use yet: APIs and the profile format still change. This guide follows the code on `main`.

## 1. Build from source

Requirements: Node.js 24 or later, and pnpm through Corepack. Development and testing happen on Windows 11.

```bash
git clone https://github.com/yousefgog177/devicelab.git
cd devicelab
corepack enable
pnpm install
pnpm turbo run build test typecheck
```

## 2. Look at a profile

A profile is one JSON file that describes a whole environment: browser, OS, CPU, GPU, display, fonts, theme, locale and network. Profiles are composed from parts in `profiles/parts/`. The composed profiles live in `profiles/composed/`.

```bash
node packages/cli/dist/bin.js profile show example-win11-edge-rtx5070ti-1440p
node packages/cli/dist/bin.js profile check win11-26200-brave-rtx5070ti-1440p
node packages/cli/dist/bin.js gpu info example-win11-edge-rtx5070ti-1440p
```

- `profile show --sources` prints where each value came from, with its label (measured, public or inferred) when it has one. `profile resolve --provenance` prints the full provenance as JSON.
- `profile check` runs the consistency rules and exits with 1 on errors.
- More in [profiles.md](profiles.md): composition, provenance, matrices, the rules and writing a profile.

## 3. Launch it

### Full mode: a real browser

```ts
import { launch } from 'devicelab';

const env = await launch('example-win11-edge-rtx5070ti-1440p', {
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
});
await env.newPage('https://example.test/');
console.log(env.report().summary());   // what was applied, and how faithfully
await env.close();
```

- **Dry run:** `dryRun: true` returns the plan (switches, preferences, protocol commands, per-field entries) without starting a browser.
- **Resource limits:** `perf: { apply: true }` runs the browser inside a container limited to the profile's cores, memory and CPU rate: a Windows Job Object on Windows; on Linux a cgroup v2 scope, started with `systemd-run --user --scope` (or, without a user systemd, in a child cgroup of a delegated subtree). No admin rights, root or sudo are needed. On Linux each limit needs its cgroup controller delegated to your user (upstream systemd delegates `cpu memory pids`; core confinement also needs `cpuset`); a limit the host cannot set is reported `unsupported` with the reason, and on a cgroup v1 host or one without a user systemd and delegation nothing is applied.
- **Patched Chromium:** with `full: { build: 'devicelab-chromium' }` and the build's `executablePath`, the browser itself reports the profile's GPU and refuses values above its limits. See `research/gpu-dataset/chromium-patches/README.md` for building it.
- **Network profiles:** the profile's `network` section is applied with the browser's own launch switches and protocol commands: TLS bounds (`--ssl-version-min`/`--ssl-version-max`), HTTP/2 and QUIC, the DNS map (`--host-resolver-rules`), proxy and PAC, treat-as-secure origins, and shaping presets (`Network.emulateNetworkConditions`). Nothing is set for the whole machine; settings that only exist as enterprise policies are reported as not applied on Windows. `await env.verifyNetwork(targets, { ignoreCertificateErrors: true })` opens pages against servers whose TLS and ALPN setup you know (for example `@devicelab/netlab` servers on 127.0.0.1) and marks a network field `exact` only when what the browser negotiated matches the profile.
- **Browser commands:** the browser session is on `env.session` (protocol connection and probe results).

### Lite mode: inside Node.js

```ts
import { launch } from 'devicelab';

const env = await launch('example-win11-edge-rtx5070ti-1440p', { engine: 'lite' });
const { page } = await env.newPage();
await page.goto('<p>hello</p>');
console.log(await page.evaluate(() => [screen.width, devicePixelRatio, navigator.hardwareConcurrency]));
await env.close();
```

- **What lite gives today (phase L1):**
  - the profile's navigator, screen, `matchMedia`, Intl and `Date` time zone, and WebGL parameter values;
  - built-ins and `CSS.supports()` gated per browser version;
  - a virtual clock (`clock: 'virtual'`).
- **Not yet:** CSS layout, painting and rendering. The report marks these `unsupported`.
- **How to select it:** from any configuration layer. From lowest to highest: `engine: 'lite'` in `devicelab.config.*`, `--engine lite` on the command line, `DEVICELAB_ENGINE=lite`, then the `engine: 'lite'` launch option. A higher layer wins, so `engine: 'full'` in code beats `DEVICELAB_ENGINE=lite`. `auto` (the default) stays on full mode until a profile meets the parity bar (ADR 0006).
  - **Typing:** `launch(p, { engine: 'lite' })` returns a `LiteEnvironment`. `launch(p)` and `launch(p, { engine: 'full' })` are typed `Environment`. If a lower layer can select lite for code without an explicit engine, type the options as `LaunchOptions`. The result is then an `AnyEnvironment`: check `env.engine` before using members that only one engine has. Pass `engine: 'full'` to pin full mode.
  - **Command line:** `devicelab launch <profile> --engine lite [--dry-run] [--json]` prints lite's platform values and report entries. Without `--dry-run`, it opens a session in-process, reads the values back and closes. Flags for a browser process (`--executable-path`, `--build`, `--cdp-transport`, `--headed`, `--host-*`, `--capture`) are refused for lite.

### Change values while a session runs

Some fields can change without relaunching: colour scheme and other media features, viewport and orientation, zoom, the languages list, network shaping (including going offline), time zone, permissions, cameras, microphones, geolocation, sensors, battery and touch.

```ts
await env.update({ theme: { colorScheme: 'dark' }, network: { shaping: { preset: 'offline' } } });
```

- **Both engines:** works in full mode, in contexts from `env.newContext()`, and in lite mode.
- **Other fields are refused:** the error names them; pass them to `launch()` instead.
- **Read back:** full mode reads the changed fields back. The report keeps a history of every update (`report.runtimeUpdates()`).

## 4. Read the applied report

Every field in the report has a status. A status is `exact` only when the session read the value back and it matched.

| Status | Meaning |
|---|---|
| `exact` | Applied and confirmed by read-back |
| `close` | Within the stated tolerance |
| `reported` | The page sees the value, but nothing enforces it |
| `approximate` | Applied with a known difference; the `reason` says why (for example `version-mismatch` or `browser-modified`) |
| `simulated` | Provided by a stand-in (for example fake media devices) |
| `unsupported` | Not applied, with a reason |

Values from inferred data are additionally labelled `predicted`, never measured. [reports.md](reports.md) has the whole report: basis, fidelity, reason codes, evidence and the generated reports. Every command is in the [CLI reference](cli.md).

## 5. Other commands

```bash
node packages/cli/dist/bin.js launch example-win11-edge-rtx5070ti-1440p --dry-run
node packages/cli/dist/bin.js compare research/gpu-dataset/reference/captures/cap-2026-12-25-nvidia-2c05-edge159-d3d11-042113.json --profile example-win11-edge-rtx5070ti-1440p
node packages/cli/dist/bin.js perf plan example-win11-edge-rtx5070ti-1440p-full
node packages/cli/dist/bin.js perf calibrate --quick
node packages/cli/dist/bin.js netlab list
node packages/cli/dist/bin.js netlab run alpn-negotiation
```

## 6. Real-browser tests

They are opt-in, so normal test runs stay fast:

```bash
DEVICELAB_E2E=1 pnpm --filter devicelab exec vitest run test/e2e-real-browsers.test.ts
```

They use the installed Edge and Brave, and the patched Chromium if it is built. Each launch uses a fresh temporary profile that is removed afterwards.
