# @devicelab/submissions

Community submission service for GPU captures. It implements the community design in
`research/gpu-dataset/phase0-plan.md` section 5 and the owner decisions in section 8.1:

- contribution licence **CDLA-Permissive-2.0**;
- raw captures are kept **12 months** and then reduced to aggregates;
- individual captures are **never published**;
- capture-kit releases are signed with **minisign**, and the owner holds the release key.

The code is complete and runs locally. Only the owner items in [TODO-owner](#todo-owner) are left: hosting, the
real release key, and the legal review of the consent text.

## Intake flow

`POST /v1/submissions` takes one capture as JSON. Nothing is stored unless every gate passes.

| #   | Gate                                                                                                                                                      | Refusal                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 0   | Content type, body size (8 MiB default), global rate limit (the HTTP layer, before the body is read)                                                      | 415 / 413 / 429                                                         |
| 1   | The body is a JSON object                                                                                                                                 | 400 `invalid-json`                                                      |
| 2   | Optional contributor key: Ed25519 signature over the body, key not revoked, per-key rate limit                                                            | 400 / 403 `contributor-key-revoked` / 429                               |
| 3   | Privacy: no personal or machine identifier anywhere (see below)                                                                                           | 422 `forbidden-field`                                                   |
| 4   | Consent: `community-opt-in`, `personalDataCollected: false`, CDLA-Permissive-2.0, a published consent-text version                                        | 422 `consent-*`, `licence-not-accepted`, `unknown-consent-text-version` |
| 5   | Schema version accepted (0.1.0, 0.2.0, 0.2.1); not a session launched with a devicelab profile                                                            | 422 `unsupported-schema-version` / `profiled-session`                   |
| 6   | Kit build in the signed allow-list, and its minisign signature verifies                                                                                   | 422 `unknown-kit-build` / `bad-kit-signature`                           |
| 7   | Allow-list parse: members not on the list are dropped; the date is kept, the time is not; OS version is cut to major.minor; browser name and version only | 422 `invalid-capture`                                                   |
| 8   | Store cap (`maxStoredSubmissions`, default 100 000)                                                                                                       | 503 `store-full`                                                        |
| 9   | `tools/collectors/gpu-dataset/check-capture.mjs` consistency checks: a fail rejects the capture, a warn stores it with a `consistency-warn` flag          | 422 `consistency-check-failed`                                          |
| 10  | Replays (the same measured payload) and bursting keys are stored but flagged, and are not counted                                                         | —                                                                       |

An accepted capture becomes a pending record in the data-pipeline review queue at
`<data>/queue/submissions/pending/`. The response returns a random deletion token.
`DELETE /v1/submissions/<id>` with `Authorization: Bearer <token>` withdraws a pending or rejected submission.

**Privacy checks** (`capture.ts`, `findForbidden`) refuse the upload instead of cleaning it, because a kit that
sends these is broken or modified. They look at two things:

- **Member names.** Machine and user names, home directories, e-mail, IP addresses, cookies, storage, history,
  serials, UUIDs, LUIDs, PCI instance paths, the user-data-dir, command lines, time zone, locale and screen size.
- **String values anywhere.** Windows and Unix file paths, `file:` URLs, UNC paths, e-mail addresses, machine-name
  patterns (Windows default `DESKTOP-`/`LAPTOP-`/`WIN-` names, `.local` host names, "Name's MacBook" style names),
  `USERNAME=`-style variables, UUIDs, LUIDs, device instance paths (`PCI\VEN_...`) and serial-number labels.
  Launch switches that carry a file path, user-data-dir or remote debugging are also refused.

The value patterns are heuristics. The test suite runs them over every pilot and reference capture to check that
they raise no false alarms. The allow-list parse (gate 7) is the main protection.

The handler never reads the peer address, the User-Agent, cookies or forwarding headers, and it logs nothing.
Responses set no cookies and are not cacheable.

## Local run mode

The local run mode serves the capture kit's submit page and the intake API on 127.0.0.1. It uses a throwaway
signing key that is made in memory at start-up and never written anywhere. It makes no network connections beyond
loopback.

```sh
export PATH="$PWD/.tools/bin:$PATH" COREPACK_ENABLE_DOWNLOAD_PROMPT=0
pnpm turbo run build --filter=@devicelab/submissions
node packages/submissions/dist/cli.js serve --dir .local-data
#   or: pnpm --filter @devicelab/submissions serve:local      (data in packages/submissions/.local-data, git-ignored)
```

It prints the submit page URL (`http://127.0.0.1:8788/` by default).

1. Open the page and press **Start**. The kit runs in the browser.
2. Review the result, tick the consent box and press **Submit**.
3. The receipt shows the submission id and the deletion token.

The server:

- binds loopback addresses only, and refuses any other host;
- signs the build hash of the page files it serves (`kit.js`, `submit.html`, `submit.js`) with the throwaway key;
- serves `kit-release.json` with that signature, so the page's upload counts as a signed release;
- serves the page with COOP/COEP headers, so it is cross-origin isolated;
- serves the consent texts under `/consent/`;
- runs the check-capture.mjs consistency checks when `tools/collectors` is present (`--no-checks` turns them off);
- runs the retention job at start-up and then daily.

If you pass `--port <n>` with a port other than 8788, the printed page URL carries `?endpoint=` so that the page
posts to the right server.

**Posting an existing capture file.** A capture from `research/gpu-dataset/reference/captures/` was made by the
runner with kit build 0.2.2. To post one:

1. Sign that build too, with `--allow-build 0.2.2:<kit.buildSha256>`.
2. Copy the capture and give the copy the community consent block: `mode: community-opt-in`,
   `personalDataCollected: false`, `uploaded: true`, `licence: CDLA-Permissive-2.0`,
   `consentTextVersion: community-consent-v1-draft`.
3. Set `kit.signed: true` in the copy.
4. Send it with `node packages/submissions/dist/cli.js submit <file> --endpoint http://127.0.0.1:8788`.

The test `test/local-e2e.test.ts` does the same steps in code.

## Reviewing, consensus, export, retention, keys

```sh
C="node packages/submissions/dist/cli.js"
$C review list --data .local-data                          # pending raw submissions: date, group, checks, flags
$C review show <sub-id> --data .local-data                 # review facts and a short summary, never the raw capture
$C review reject <sub-id> --data .local-data --by "<your name>" --note "why"
$C consensus --data .local-data                            # candidates into <data>/queue/consensus (pending)
$C review list --data .local-data --queue consensus
$C review approve <rec-cons-...> --data .local-data --queue consensus --by "<your name>"   # -> community-accepted
$C export --data .local-data --out dataset.json            # the publishable dataset (below)
$C retention --data .local-data                            # 12-month job (the serve commands also run it daily)
```

- **Review decisions.** Approve and reject go through `ReviewQueue.approve`/`reject` in
  `@devicelab/data-pipeline`. They need an interactive terminal and a person's name: the queue refuses automated
  names.
  - A rejected raw submission is left out of consensus and aggregates.
  - An approved raw submission can no longer be withdrawn with its deletion token.
  - Approving a consensus candidate promotes the value to `community-accepted`.
- **Export.** The export contains per-group aggregates and the accepted consensus values.
  - Categorical values are shown only for clusters of at least 3 submissions; smaller clusters show a hash and a
    count.
  - Groups with fewer than 3 counted submissions are withheld entirely (`--min-group`).
  - It never contains submission ids, contributor keys, deletion tokens, captures or dates finer than a day.
- **Retention.**
  1. Submissions older than 12 calendar months are folded into their group's aggregate.
  2. Their raw records are then deleted, whatever their review state.
  3. An interrupted run is finished by the next run without counting anything twice.

**Contributor keys.** A contributor key is optional and pseudonymous, and it is never an account.

- **Create.** The page makes the key with WebCrypto and keeps it in the browser. Scripted contributors use
  `keys create --out me.key.json` and `submit <file> --key me.key.json`.
- **Revoke, by the contributor.** On the page, use "Revoke and forget". From a script, use
  `keys revoke --key me.key.json --endpoint <url>`. Either way the server receives a request signed by that key.
  - The key's later uploads are refused.
  - Its earlier submissions still count.
- **Revoke, by an operator.** Use `keys revoke <ck-id> --data <dir> --by <name> --reason <text>`, for example for a
  poisoning source.
  - The key's later uploads are refused.
  - Its submissions stop counting in consensus, aggregates and the export.
- `keys list --data <dir>` shows the revocations, and `keys id <file>` prints a key's id.
- The server stores only `ck-` plus a hash of the public key.

## Data layout

```text
<data>/queue/submissions/{pending,approved,rejected}/rec-sub-<id>.json   raw submissions (review queue records)
<data>/queue/consensus/{pending,approved,rejected}/rec-cons-*.json       consensus candidates
<data>/aggregates/<group>.json                                           per-group aggregates (retired + live)
<data>/keys/revoked.json                                                 revoked contributor ids (hashes), dates
<data>/reports/consensus-<date>.json                                     consensus run reports (no captures)
```

## Service mode

```sh
node packages/submissions/dist/cli.js serve --config service.json
```

`service.json` fields:

- `dataDir`
- `publicKeyFile`: the owner's minisign `.pub`
- `releasesFile`: `{ "releases": [{ "version", "buildSha256", "minisig" }] }`
- `host`, `port`
- `allowedOrigins`: the hosted page origin
- `repoRoot`: enables the consistency checks
- `maxBodyBytes`, `maxStoredSubmissions`
- `retentionMonths`: default 12
- `consentTextVersions`: added to the published texts

Service mode runs the retention job daily in the process. It does not serve the page.

## TODO-owner

These items are for the owner only. The code has no workarounds for them.

- **TODO-owner: hosting.**
  - Serve the kit page over HTTPS with COOP/COEP headers.
  - Run `serve --config` behind it.
  - Set the page's `<meta name="devicelab-endpoint">` in `submit.html` to the public API URL, and list the page
    origin in `allowedOrigins`.
  - Configure the front proxy so that it does not log IP addresses, and rotate transport-level logs within 24 hours
    (section 5.1).
  - Back up `<data>` and keep the process (and so its daily retention job) running, or schedule
    `cli.js retention`.
  - The rate limiter is per process: run a single instance or add a shared limiter.
- **TODO-owner: the real release key.**
  - Generate the minisign key pair and keep the secret key offline.
  - Sign each kit release build hash:
    `printf %s <buildSha256> > build.sha256 && minisign -Sm build.sha256 -t "devicelab capture-kit <version>"`.
  - Publish `kit-releases.json`, and set `kit-release.json` next to the hosted page to
    `{ version, buildSha256, minisig }`.
  - The local run mode's throwaway key and `scripts/minisign-test-key.mjs` are for tests only.
- **TODO-owner: legal review of the consent text.**
  - `research/gpu-dataset/capture-kit/consent/v1.md` is `community-consent-v1-draft`, a draft pending legal review.
    Do not open the public endpoint on it.
  - After the review, publish the final text as a new versioned file, list it in `CONSENT_TEXTS` (`src/consent.ts`)
    with status `final`, and drop the draft version from the accepted list.
