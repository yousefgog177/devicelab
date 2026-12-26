# Changelog

Generated from the git history by `node tools/release/changelog.mjs`; regenerate it rather than editing it.
Code packages share one version (`v<version>` tags). `@devicelab/profiles` and `@devicelab/surface` carry date
versions (`data-<YYYY.M.D>` tags). Entries are grouped by the package or area each commit touches most. See
[docs/release.md](docs/release.md). Nothing has been published to npm yet.

## Unreleased

### devicelab

- TLS bounds through the switches; refuse the devtools option ([6587e9b](https://github.com/yousefgog177/devicelab/commit/6587e9b023dc30c4f050f420385d4b911a4f57c5), 2026-12-26). Also touches: @devicelab/rules.
- Error reference, installed-browser fallback, README progress ([720816a](https://github.com/yousefgog177/devicelab/commit/720816aefe2dbb8101e605a4bd0ce2e0ad510fbc), 2026-12-26). Also touches: @devicelab/full, @devicelab/schema, @devicelab/surface, Documentation, Tools, Repository.
- Runtime changes: env.update(patch) for both engines ([799bd3e](https://github.com/yousefgog177/devicelab/commit/799bd3ef99be6872a3d2d011469af0c3833db800), 2026-12-26). Also touches: @devicelab/full, @devicelab/lite, @devicelab/schema, Documentation.
- Browser contexts in full mode ([2445770](https://github.com/yousefgog177/devicelab/commit/24457707300b9cdb371ed103ff6b84a2d09c004a), 2026-12-26). Also touches: @devicelab/full, @devicelab/instrumentation, Documentation.
- Start the browser inside the Windows job object ([c5a1317](https://github.com/yousefgog177/devicelab/commit/c5a1317949719f52fbaaf440d3217029ffe20b17), 2026-12-26). Also touches: @devicelab/full, @devicelab/perf, Documentation.
- Lite engine selectable from every config layer and the CLI ([988dc80](https://github.com/yousefgog177/devicelab/commit/988dc807169a2d5d53f2953689e017bbe27bd3b0), 2026-12-26). Also touches: @devicelab/cli, Documentation.
- Evidence store in launch(), evidence CLI, lite orientation parity ([92789ee](https://github.com/yousefgog177/devicelab/commit/92789ee4216dab459449b7c3d404f9feb24dfe6b), 2026-12-26). Also touches: @devicelab/cli, @devicelab/lite, Documentation, Repository.
- GPU values in real sessions, session capture, capability matrix, CI on Linux ([13230b5](https://github.com/yousefgog177/devicelab/commit/13230b50b439c17a5cf91abb08eaca1b3ee03c98), 2026-12-26). Also touches: @devicelab/cli, @devicelab/data-pipeline, @devicelab/evidence, @devicelab/full, @devicelab/graphics, @devicelab/instrumentation, @devicelab/lite, @devicelab/perf, @devicelab/profiles, @devicelab/rules, @devicelab/schema, @devicelab/submissions, @devicelab/surface, @devicelab/validate, Research data, Reports, Documentation, Tools, CI, Repository.

### @devicelab/cli

- devicelab doctor: read-only host self-check ([42c0fa1](https://github.com/yousefgog177/devicelab/commit/42c0fa14dde34cb49d4399171d5e901d9eddbaa5), 2026-12-26). Also touches: @devicelab/full, @devicelab/netlab, @devicelab/perf, Documentation.

### @devicelab/data-pipeline

- Expect only shipped font families in the fonts collector test ([bfca55c](https://github.com/yousefgog177/devicelab/commit/bfca55c1dc70e0311c782193ff11e0c808452a47), 2026-12-26).
- Format the fonts collector ([aa76d88](https://github.com/yousefgog177/devicelab/commit/aa76d88c83e7a5e1bcc1f605188d9476a477a8b2), 2026-12-26).
- Fonts part lists only fonts that ship with Windows ([89192cc](https://github.com/yousefgog177/devicelab/commit/89192ccc3f6ef72ac65d4b0473e28266d1249d3d), 2026-12-26). Also touches: @devicelab/rules, Profile data, Documentation.
- Measured Windows 11 26300 theme part from a harvest probe ([9157062](https://github.com/yousefgog177/devicelab/commit/9157062ca6acba4fe3c718a65dede9e9b2e893c5), 2026-12-26). Also touches: @devicelab/profiles, Profile data, Research data, Documentation.

### @devicelab/full

- Battery and gamepads from the profile in full mode ([23b0906](https://github.com/yousefgog177/devicelab/commit/23b0906a048886c5c44982cfb90dfd0130a2fd18), 2026-12-26). Also touches: devicelab, Documentation.
- Keyboard layouts in full mode ([77fbb31](https://github.com/yousefgog177/devicelab/commit/77fbb31167baa56ff730f14f9b14a76339dff270), 2026-12-26). Also touches: devicelab, Documentation.
- Network check: allow for navigator.connection rounding and noise ([9ffb20b](https://github.com/yousefgog177/devicelab/commit/9ffb20bde1a580d312dec7b46789b33a2a0a3bb2), 2026-12-26).
- Patched build: video answers and TreesInViz from the profile ([ef6bdad](https://github.com/yousefgog177/devicelab/commit/ef6bdade05261d70b83ad81c548e9f9826a6e661), 2026-12-26). Also touches: devicelab, @devicelab/graphics, Documentation.
- Import devicelab: device-profile emulation for testing (not ready for use) ([1515c19](https://github.com/yousefgog177/devicelab/commit/1515c19e693c8ae52ae78a194c0493e2b10debb1), 2026-12-25). Also touches: devicelab, @devicelab/cli, @devicelab/data-pipeline, @devicelab/graphics, @devicelab/instrumentation, @devicelab/netlab, @devicelab/perf, @devicelab/profiles, @devicelab/rules, @devicelab/schema, @devicelab/submissions, @devicelab/validate, Profile data, Research data, Documentation, Plans, Tools, CI, Repository.

### @devicelab/graphics

- Video capability answers from the GPU part in real sessions ([0056c4f](https://github.com/yousefgog177/devicelab/commit/0056c4fd02b81429d0b7fdc472180d6f5c4881fb), 2026-12-26). Also touches: devicelab, @devicelab/full, Documentation.

### @devicelab/lite

- Intl and encoding data measured in Edge 159; three more rules; lite Intl answers ([7d0208f](https://github.com/yousefgog177/devicelab/commit/7d0208f0ca3c82df944c5fbecfc8a4747221d9df), 2026-12-26). Also touches: @devicelab/rules, Research data, Documentation.
- Lite: device, permission, network and privacy values from the profile ([64e6f11](https://github.com/yousefgog177/devicelab/commit/64e6f11384674afb101edbfbc6f3f94b22819367), 2026-12-26). Also touches: devicelab, @devicelab/full, @devicelab/surface, Documentation.
- Lite: iframe install, window.open, frame read-back ([890ba97](https://github.com/yousefgog177/devicelab/commit/890ba97f64df551898053dbdc294a6fa411efcbd), 2026-12-26). Also touches: @devicelab/cli, Reports, Documentation.
- Lite: DOM fixes from the web-platform-tests run, scoped fetch ([5051dc8](https://github.com/yousefgog177/devicelab/commit/5051dc897825b15237d186d10f7837c12eddfaa3), 2026-12-26). Also touches: @devicelab/wpt, Reports, Documentation.
- Real-browser full mode, lite mode L1, Brave, resource limits, more profiles ([0296896](https://github.com/yousefgog177/devicelab/commit/0296896e60986edf974922e5947896ef682394a6), 2026-12-26). Also touches: devicelab, @devicelab/cli, @devicelab/full, @devicelab/graphics, @devicelab/netlab, @devicelab/perf, @devicelab/profiles, @devicelab/rules, @devicelab/schema, @devicelab/validate, Profile data, Research data, Documentation, Tools, Repository.

### @devicelab/netlab

- Network lab v2: fault injection, socket shaping and scenario packs ([1dd8c5d](https://github.com/yousefgog177/devicelab/commit/1dd8c5dcf4aa195b413375d984644d3192d82be8), 2026-12-26). Also touches: @devicelab/cli, Documentation.

### @devicelab/perf

- Linux resource limits: start the browser in a cgroup v2 scope ([339fa76](https://github.com/yousefgog177/devicelab/commit/339fa76653e54e139b2e36f8cd36fc6908bbb7cf), 2026-12-26). Also touches: devicelab, Documentation.

### @devicelab/profiles

- Resolve browser channel aliases to pinned versions ([56449c9](https://github.com/yousefgog177/devicelab/commit/56449c9731a0540adc9778332453da0dffcb056f), 2026-12-26). Also touches: @devicelab/full, @devicelab/lite, @devicelab/rules, Documentation, Repository.
- Profile authoring commands: lint, new, diff, export; rules list and explain; part new ([4519cc3](https://github.com/yousefgog177/devicelab/commit/4519cc3fe9c05892ee5ac7294bc9c29363de9837), 2026-12-26). Also touches: @devicelab/cli, @devicelab/rules, Profile data, Documentation.

### @devicelab/rules

- Rules: 29 more consistency rules (71 total) with a coverage map ([60cad6f](https://github.com/yousefgog177/devicelab/commit/60cad6f8c38d1af8c46c5360838b76d4f0cef461), 2026-12-26). Also touches: Documentation.

### @devicelab/surface

- Lite engine in launch(), calibration, Firefox, more GPUs, reports, evidence ([f416b4e](https://github.com/yousefgog177/devicelab/commit/f416b4e142b5fee7fbbb422ed15512d83ccc3f40), 2026-12-26). Also touches: devicelab, @devicelab/cli, @devicelab/data-pipeline, @devicelab/evidence, @devicelab/full, @devicelab/lite, @devicelab/perf, @devicelab/profiles, @devicelab/rules, @devicelab/schema, @devicelab/submissions, @devicelab/validate, Profile data, Research data, Reports, Documentation, Plans, Tools, Repository.

### @devicelab/wpt

- Web-platform-tests runner, network profiles in full mode, README progress ([27b67ed](https://github.com/yousefgog177/devicelab/commit/27b67edb136aba60581328bbe387935cf98cd45e), 2026-12-26). Also touches: devicelab, @devicelab/cli, @devicelab/full, Reports, Documentation, Repository.

### Documentation

- ADRs 0011-0014, 0016, 0018, 0019 drafted (proposed) ([01ab6a9](https://github.com/yousefgog177/devicelab/commit/01ab6a9e651b556e4dc1605d4e8c2d0ccbb03a48), 2026-12-26).
- Docs: runtime changes with env.update() and the runtimeUpdates history ([098e12d](https://github.com/yousefgog177/devicelab/commit/098e12d1300ee38037ab8a367c09df4acde20ec9), 2026-12-26).
- Status page: J9 row and the running items ([fff98c9](https://github.com/yousefgog177/devicelab/commit/fff98c955bc9f96b483569abe2c019cf7d2844f0), 2026-12-26).
- Documentation: profiles, reports, CLI reference and docs index ([203eb99](https://github.com/yousefgog177/devicelab/commit/203eb997146ae8125f74fe88340ad4db51a1e6ae), 2026-12-26). Also touches: Tools, Repository.

### Repository

- Initial commit ([5e653c9](https://github.com/yousefgog177/devicelab/commit/5e653c9137c2a5d9d9810bb67f83d05e93dcd7ca), 2026-12-25).
