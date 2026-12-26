# Questions for the owner

Updated 2026-12-25. **Owner answered: "do the default for all" (2026-12-25).** Write your answer after each **Answer:**. A short "yes", "no" or a letter is enough. If you leave an item blank, I use the **Default**, which is my recommendation.

---

## A. Decisions (11 answered, 6 new)

**1. Report status words** (ADR 10, `docs/adr/0010-applied-report-statuses-mechanisms-evidence.md`)
The code uses two different sets of status words today. One set is needed for every report.
- (a) ADR 10's proposal: `status` = exact / close / reported / approximate / simulated / unsupported, plus `basis` (measured / public / inferred / authored) and a derived `fidelity`. Inferred values always show as `predicted`.
- (b) The plans/02 words only: exact / approximated / simulated / unsupported.
- Default: (a).

Answer: **default** (owner, 2026-12-25)

**2. The proposed ADRs** (`docs/adr/0002`, `0003`, `0005`, `0006`, `0008`, `0015`)
Approve all of them as written? Name any you want changed.
- Default: approve all. The detailed open questions inside each ADR keep their recommended options.

Answer: **default** (owner, 2026-12-25)

**3. Parity-bar numbers** (ADR 6)
The plans fix 7 numbers. ADR 6 proposes the missing details: minimum suite sizes, per-page floors, caps of at most 2% for exclusions, and "the bar must hold for 3 nightly runs in a row".
- Default: accept ADR 6's proposals.

Answer: **default** (owner, 2026-12-25)

**4. Configuration order** (`docs/adr/notes/config-precedence-conflict.md`)
plans/02 and plans/09 disagree on the order. The code follows plans/09:
defaults < config file < CLI flags < environment variables < `launch()` options.
- Default: keep the plans/09 order and update plans/02 with the diff in that note.

Answer: **default** (owner, 2026-12-25)

**5. Inferred GPU values in shipped profiles**
An inferred value is a prediction for a card nobody has measured yet. When a profile contains them:
- (a) allow them, clearly labelled `predicted` in the report;
- (b) allow them only with an opt-in flag;
- (c) never ship them.
- Default: (a). Below confidence 0.5, warn.

Answer: **default** (owner, 2026-12-25)

**6. Vendor spec facts** (NVIDIA and Intel website terms forbid automated scraping)
- (a) Keep copying facts by hand, with a citation for each one (what we do now).
- (b) Also get a legal review.
- (c) Ask the vendors for permission or a data feed.
- Default: (a), and (b) before the public release.

Answer: **default** (owner, 2026-12-25)

**7. GPU workarounds on cross-vendor profiles**
Example: an Intel profile running on this NVIDIA card. The browser then applies Intel's driver workarounds and drops NVIDIA's. That's faithful to the profile, but less stable on the real GPU.
- (a) Keep only the profile's workarounds.
- (b) Also add back a short reviewed list of host-GPU workarounds for stability, and show them in the report.
- Default: (b).

Answer: **default** (owner, 2026-12-25)

**8. Community submissions: retention and publishing**
- Keep raw captures for **12 months**, then keep only aggregates?
- Never publish individual captures, only per-card consensus values and distributions?
- Default: yes to both.

Answer: **default** (owner, 2026-12-25)

**9. Signing capture-kit releases**
- Tool: (a) Sigstore or (b) minisign.
- Who holds the release key?
- Default: (b) minisign, key held by you.

Answer: **default** (owner, 2026-12-25)

**10. Out-of-scope plan items**
I've left out everything whose purpose is hiding automation or passing bot/fingerprinting detection. That covers plans/13's "unaware"/ordinary-session parts, PLAN principle 9, plans/04 §5.2, the detection-compatibility harness, and ADRs 17, 20 and 21. All are listed as skipped in the code and ADRs.
- Mark them "out of scope" in the plans too, so nobody builds them by mistake?
- Default: yes.

Answer: **default** (owner, 2026-12-25)

**11. What comes next, after the current GPU work**
- (a) Lite engine spike (plans/05): heavy compiling.
- (b) Network lab (plans/11).
- (c) Community submission service (upload, checks, review queue).
- (d) Linux build of devicelab Chromium.
- Default: (c), then (a).

Answer: **default** (owner, 2026-12-25)

**12. Unreviewed host-GPU workaround** (new, raised by the decision-7 implementation)
The host stability list has one entry so far, NVIDIA `disable_graphite_d3d11_delay_flush` (Chromium driver-bug entry 506), marked `reviewed: false`. It is applied today, with a warning in the plan.
- (a) Apply only entries a person has reviewed. Nothing is applied until someone reviews this one.
- (b) Keep applying unreviewed entries, with the warning.
- Default: (a). It matches your decision 7, "a reviewed list".

Answer:

**13. Missing supplemental CJK fonts** (rule `fonts.defaults-installed`)
Some of Chromium's per-script default fonts (Japanese serif and others) name the Windows supplemental CJK fonts: Yu Mincho, Batang, MingLiU and more. These are an optional Windows feature. The measured font list of this PC (`research/os/fonts/dev-win11-local.json`) lacks them, so the example profile gets a warning.
- (a) Keep it a warning.
- (b) Make it an error.
- (c) Only a note.
- Default: (a).

Answer:

**14. Brave pilot capture** (`research/gpu-dataset/pilot/captures/`)
Brave's privacy protection changes WebGL values by ±1 and randomises canvas readback, so its numbers are not GPU facts. The checker marks the Brave pilot capture `gpuFactsUsable: false`, and records never use it.
- (a) Keep it as history, unused.
- (b) Delete it.
- Default: (a).

Answer:

**15. Which capture anchors a profile** (compare)
A profile's browser can match a pilot capture of the card while a reference capture of the same card comes from another browser. **Today the code prefers the same-browser pilot capture.**
- (a) Keep that: same browser first. Browser-dependent fields such as the ANGLE strings then match.
- (b) Prefer the reference capture (measured with locked clocks).
- Default: (a), the current behaviour.

Answer:

**16. ADR 4 open questions** (`docs/adr/0004-lite-mode-engine-base.md`, the lite-engine spike)
The ADR lists 10 open questions, each with a recommended option. Two need you directly:
- Q2: may I install the Rust toolchain via rustup (about 300 MB download, estimated)?
- Q8: which drive takes the spike's roughly 15 GB (estimated)? C: and D: are both about 90 % full.
- Default: the ADR's recommended option for every question, yes to rustup, and the drive with more free space when the spike starts.

Answer:

**17. Two new reason codes** (ADR 10 vocabulary)
Two places use `not-applied` because nothing closer exists. One is a host with no rights to cap CPU frequency. The other is a browser that does not know a CDP command.
- (a) Add the codes `host-permission` and `browser-unsupported`.
- (b) Keep `not-applied` with a detail text.
- Default: (a).

Answer:

---

## B. Actions for you (no decision needed)

1. **GPU clocks:** the reference capture is done. If the clocks are still locked, run `nvidia-smi --reset-gpu-clocks` in an administrator prompt.
2. **VS Code:** if the red TypeScript errors are still there, choose "TypeScript: Select TypeScript Version → Use Workspace Version".

---

## C. Already parked (no answer needed now)

- **Licence:** Apache-2.0, chosen by the owner on 2026-12-25 (`LICENSE`, `NOTICE`).
- **Rentals and a laptop RTX 3070 capture:** later, when the package is ready.

---

## D. Decided overnight, review in the morning (2026-12-26)

Each item was decided with the default that keeps work moving. Say if you want any of them changed.

1. **History rewrite: done by the main session** on the owner's direct order (2026-12-26). The generated trailer lines were removed from every commit message and `main` was force-pushed (now `0296896`, same trees). The old history stays on the local branch `backup/pre-trailer-removal`; nothing is merged from it.
2. **Research brief preambles taken out of the repo.** `research/briefs/_agent-preamble.md` and `_crosscheck-preamble.md` are instruction texts that can't be reworded neutrally. They're untracked and listed in `.gitignore`; local copies are kept.
3. **`research/decisions.md` wording.** D-004 and the decision after it were reworded with no actor. The decisions themselves are unchanged.
4. **Review guard name.** The data pipeline's list of automated reviewer names now uses `assistant` in place of a product name. Behaviour is the same for every other name.
5. **Brave part.** A missing value used an unknown status; it now uses the existing `not-in-research`.
6. **Patched-Chromium selection.** It's chosen with the launch option `full: { build: 'devicelab-chromium' }`, not a separate browser name (ADR 15 suggested one), so one profile can run on stock or patched builds.
7. **Shared package name.** `@devicelab/surface`, the name plans/02 gives for "the platform surface per browser version".
8. **Lite engine selection.** Lite runs only through `launch(…, { engine: 'lite' })` for now. The environment variable, CLI flag and config file give a clear error until the CLI can show a lite session.
9. **Large downloads deferred.**
   - The lite-engine L2 prototype (Rust toolchain and crates, a few hundred MB) and Firefox for the WebDriver BiDi work (about 100 MB) wait for your OK, because of the data allowance.
   - Work that needs no large download goes first.
10. **Windows Firefox profile kept.** `win11-26200-firefox-1080p` has no theme part: no Windows gecko theme was harvested. It's tagged `theme-missing` and not counted toward M1. Deleting its two files is safe if you'd rather not ship the gap.
11. **Hybrid CPU frequency caps.** On a host marked `hybrid`, the Windows frequency-cap plan also sets the efficiency-class-1 settings (`PROCFREQMAX1`, `PROCTHROTTLEMAX1`), checked against `powercfg` on this PC. When the host isn't checked, the plan says so in its note.
12. **Intel and AMD GPU parts are inferred across vendors.** The schema requires every inferred record to have an anchor. With no measured Intel or AMD card, the anchor is the RTX 5070 Ti reference, and each record says plainly that the anchor is a different vendor. Caps that depend on the vendor are left out; the rest are labelled low confidence (0.4–0.45).
13. **Lite mode doesn't block popups.** `window.open` in lite opens a page without a popup blocker. Browsers block popups opened without a user gesture, and lite has no user activation to tell the difference. Blocking by default would make every `window.open` return null. `browser.settings.popups` stays `unsupported` in lite, with that reason. One WPT test therefore passes in lite while Edge blocks its popup.
14. **Linux scope test in CI left as skip.** The real cgroup-scope test needs a running user systemd, which GitHub's hosted Ubuntu runners usually lack. `sudo loginctl enable-linger runner` in CI might enable it, but it isn't added: the test skips cleanly, and the Linux executor's unit tests run on both runners.
