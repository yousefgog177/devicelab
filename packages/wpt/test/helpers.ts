import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
/** A tiny fake WPT tree written for these tests (not from WPT): its own testharness.js stand-in and test files. */
export const fixtureRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'wpt');
/** The sparse WPT checkout the real runs use (gitignored; see the package README). */
export const checkoutRoot = path.join(repoRoot, '.cache', 'sources', 'wpt');
export const PROFILE = 'example-win11-edge-rtx5070ti-1440p';
