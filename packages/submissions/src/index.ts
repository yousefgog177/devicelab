/**
 * @devicelab/submissions: community submission service for GPU captures (research/gpu-dataset/phase0-plan.md
 * section 5, owner decisions 8.1).
 *
 *   capture.ts     consent, forbidden identifiers, allow-list sanitisation
 *   minisign.ts    minisign Ed25519 verification (node:crypto); throwaway test keys
 *   releases.ts    allow-list of signed capture-kit builds
 *   ingest.ts      ingestion gates; check-capture.mjs consistency checks as a library
 *   server.ts      node:http API (POST/DELETE /v1/submissions, POST /v1/contributor-keys/revoke, GET /v1/kit-releases,
 *                  GET /v1/health); optional static pages
 *   local.ts       local run mode: submit page + API on loopback with a throwaway key (cli.js serve --dir)
 *   keys.ts        contributor key lifecycle: create (scripted), revoke (contributor or operator)
 *   review.ts      reviewer path into the data-pipeline review queues (cli.js review)
 *   export.ts      the published dataset: aggregates and accepted values, never individual captures
 *   ratelimit.ts   per-process token buckets (global, per pseudonymous contributor key)
 *   store.ts       raw submissions in the data-pipeline review queue (pending)
 *   consensus.ts   grouping, corroboration, outliers, minority clusters, replays, anchors; candidates; promotion
 *   aggregates.ts  per-group aggregates (no individual captures)
 *   retention.ts   12-month retention of raw submissions (job and daily schedule)
 */
export const packageName = '@devicelab/submissions';

export * from './aggregates.js';
export * from './anchors.js';
export * from './capture.js';
export * from './consensus.js';
export * from './consent.js';
export * from './export.js';
export * from './fields.js';
export * from './group.js';
export * from './ingest.js';
export * from './keys.js';
export * from './local.js';
export * from './minisign.js';
export * from './ratelimit.js';
export * from './releases.js';
export * from './retention.js';
export * from './review.js';
export * from './server.js';
export * from './stats.js';
export * from './store.js';
export * from './util.js';
