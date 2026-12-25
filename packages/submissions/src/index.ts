/**
 * @devicelab/submissions: community submission service for GPU captures (research/gpu-dataset/phase0-plan.md
 * section 5, owner decisions 8.1).
 *
 *   capture.ts     consent, forbidden identifiers, allow-list sanitisation
 *   minisign.ts    minisign Ed25519 verification (node:crypto); throwaway test keys
 *   releases.ts    allow-list of signed capture-kit builds
 *   ingest.ts      ingestion gates; check-capture.mjs consistency checks as a library
 *   server.ts      node:http API (POST/DELETE /v1/submissions, GET /v1/kit-releases, GET /v1/health)
 *   ratelimit.ts   per-process token buckets (global, per pseudonymous contributor key)
 *   store.ts       raw submissions in the data-pipeline review queue (pending)
 *   consensus.ts   grouping, corroboration, outliers, minority clusters, replays, anchors; candidates; promotion
 *   aggregates.ts  per-group aggregates (no individual captures)
 *   retention.ts   12-month retention of raw submissions
 */
export const packageName = '@devicelab/submissions';

export * from './aggregates.js';
export * from './anchors.js';
export * from './capture.js';
export * from './consensus.js';
export * from './consent.js';
export * from './fields.js';
export * from './group.js';
export * from './ingest.js';
export * from './minisign.js';
export * from './ratelimit.js';
export * from './releases.js';
export * from './retention.js';
export * from './server.js';
export * from './stats.js';
export * from './store.js';
export * from './util.js';
