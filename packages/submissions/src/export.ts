/**
 * The published community dataset (owner decision 8.1: individual captures are never published).
 *
 *   { licence, consentTexts, generated, minGroupSubmissions, groups: [...], accepted: [...], withheldGroups }
 *
 *   groups     per group (card x browser major x backend x driver branch): counts, categorical clusters (a value only
 *              for clusters of at least 3 submissions, otherwise its hash) and perf histograms with an approximate
 *              distribution, from aggregates.ts. A group with fewer than `minGroupSubmissions` counted submissions
 *              is withheld entirely: its histograms would describe one or two devices.
 *   accepted   consensus values a named reviewer approved (recordClass community-accepted), from the consensus queue.
 *
 * Nothing in it names a submission, a contributor key, a deletion token or a date finer than the group's update day.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stableStringify } from '@devicelab/data-pipeline';
import { AggregateStore, DEFAULT_MIN_PUBLISH_COUNT, type PublishedField } from './aggregates.js';
import { COMMUNITY_LICENCE } from './capture.js';
import { type CommunityAcceptedValue, communityAccepted, consensusQueue } from './consensus.js';
import { KNOWN_CONSENT_TEXT_VERSIONS } from './consent.js';
import type { GroupKey } from './group.js';
import type { SubmissionStore } from './store.js';

export interface PublishedDataset {
  licence: typeof COMMUNITY_LICENCE;
  consentTexts: readonly string[];
  generated: string;
  minGroupSubmissions: number;
  groups: { group: GroupKey; updated: string; submissions: number; fields: Record<string, PublishedField> }[];
  withheldGroups: number;
  accepted: CommunityAcceptedValue[];
}

export interface ExportOptions {
  store: SubmissionStore;
  date: string;
  minGroupSubmissions?: number;
  /** Operator-revoked contributor ids (keys.ts), left out of the refreshed aggregates. */
  excludeContributors?: ReadonlySet<string>;
}

/** Refreshes the aggregates from the live store and returns the publishable dataset. */
export function buildPublishedDataset(opts: ExportOptions): PublishedDataset {
  const min = opts.minGroupSubmissions ?? DEFAULT_MIN_PUBLISH_COUNT;
  const aggregates = new AggregateStore(opts.store.dataDir);
  aggregates.refresh(opts.store, opts.date, opts.excludeContributors);
  const all = aggregates.published();
  const groups = all.filter((g) => g.submissions >= min);
  return {
    licence: COMMUNITY_LICENCE,
    consentTexts: KNOWN_CONSENT_TEXT_VERSIONS,
    generated: opts.date,
    minGroupSubmissions: min,
    groups,
    withheldGroups: all.length - groups.length,
    accepted: communityAccepted(consensusQueue(opts.store.dataDir)),
  };
}

export function writePublishedDataset(file: string, dataset: PublishedDataset): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${stableStringify(dataset)}\n`);
}
