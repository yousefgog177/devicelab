# Microsoft Edge 159 — R2 browser notes

First pass, 2026-12-20. Review state: draft. Pinned: Edge stable 159.0.4402.72, beta 160.0.4443.27 (`research/pins.json`). Edge is closed source, so claims come from Microsoft's published docs (vendor-doc) and from the Chromium source they build on. Anything that needs observation is marked needs-probe.

## Policies (`edge-policies.json`)
- **Edge-only policies.** Microsoft's policy reference lists 807 policies. It was rendered from docs commit `f3861ca06c6be1983f25975905c9006ba73529f8`, updated 2026-12-09. 379 of them have no counterpart in Chromium's `components/policy/resources/templates/policies.yaml@159.0.8154.112` (1,424 Chromium policies); 428 are shared.
- **Where they cluster.** The largest groups of Edge-only policies are "Additional" (173), "Internet Explorer Mode" (27), "Identity and sign-in" (21), "Startup/home/new tab" (15), "SmartScreen" (9), "Enhanced Security Mode" (7), "Performance" and "Sleeping tabs".
- **Compatibility-relevant Edge-only policies.** Per-policy pages were fetched for these:

| Policy | Supported (Windows) | Note |
|---|---|---|
| TrackingPrevention | ≥ 78 | Off(0), Basic(1), Balanced(2), Strict(3); if unset, the user chooses |
| AllowTrackingForUrls | (index only) | Tracking-prevention exceptions |
| SmartScreenEnabled / SmartScreenPuaEnabled | ≥ 77 / ≥ 80 | Microsoft Defender SmartScreen |
| EnhanceSecurityMode | ≥ 98 | Enhanced security mode (affects JIT and site behaviour) |
| InternetExplorerIntegrationLevel | ≥ 77 | IE mode |
| AutomaticHttpsDefault | 92-139 (obsolete) | Edge's former automatic HTTPS |
| DiagnosticData, PersonalizationReportingEnabled, EdgeShoppingAssistantEnabled, ImplicitSignInEnabled | see records | Telemetry, shopping and sign-in |
| DefinePreferredLanguages | (index only) | Ordered preferred-language list sent to sites |

- **Shared policies with version history.**
  - `UserAgentReduction` is supported 99-144. Its page says the User-Agent header "has been reduced by default since Microsoft Edge version 119".
  - `UserAgentClientHintsGREASEUpdateEnabled` is supported 102-133.
  - `HttpsUpgradesEnabled` (≥ 136) says that since Edge 120, Edge tries to upgrade HTTP navigations to HTTPS.
  - `BlockThirdPartyCookies` is supported ≥ 77.

## Tracking prevention
- Default level: **Balanced**. Source: https://learn.microsoft.com/en-us/microsoft-edge/web-platform/tracking-prevention, which reads "Balanced (Default) - The default level of tracking prevention...".
- How Balanced affects third-party cookies and storage for a given site is not documented at request level. It is recorded as needs-probe in `differences.json` (`diff-third-party-cookies-default`).

## User agent and client hints
- **UA string.** Microsoft's UA guidance (https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance) gives the Windows UA as `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0`: the Chromium UA plus an `Edg` token.
- **Sample header matches the port.** The same page's sample header, `"Not_A Brand";v="8", "Chromium";v="120", "Microsoft Edge";v="120"`, is reproduced exactly by the ported Chromium algorithm with brand "Microsoft Edge" and seed 120. `ua-ch.json` checks this on every run.
- **Modelled values for the pinned versions.**
  - Edge 159: `"Microsoft Edge";v="159", "Not/A)Brand";v="8", "Chromium";v="159"`.
  - Edge 160 (beta): `"Chromium";v="160", "Microsoft Edge";v="160", "Not)A;Brand";v="99"`.
  - Both are `needs-probe`. The full-version list is left null, because the version Edge puts on the Chromium brand cannot be read from source.

## Differences from Chrome in compat data
- BCD 8.1.14 lists 66 features supported ("yes") in Chrome 159 but not in Edge 159, and 5 the other way round (`bcd-diff.json` summary).
- `differences.json` lists them per feature area under `values.edge.differsFromChrome`.

## Gaps
- **No machine-readable sources.** Edge's ADMX templates and the docs' source repository were not used: `MicrosoftDocs/Edge-Enterprise` returned "Repository not found" to `git ls-remote`. Rendered learn.microsoft.com pages were parsed instead.
- **Supported versions only for a curated set.** `supportedOn` is filled only for the curated detail set (17 policies); the index page carries no versions.
- **Unknown default feature states.** Edge's default states for Chromium features, and its field-trial configuration, are not public. They need the probe or R14's variations work.
