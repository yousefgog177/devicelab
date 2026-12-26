/**
 * End-to-end: the built-in scenarios against a real Chromium-family browser. Opt-in, because it starts browsers:
 *
 *   DEVICELAB_E2E=1 pnpm --filter @devicelab/netlab exec vitest run test/e2e-browser.test.ts
 *
 * Browser: Microsoft Edge, `DEVICELAB_E2E_EDGE` or the standard Windows install path; skipped when the file does not
 * exist. `DEVICELAB_E2E_HEADED=1` shows windows. Every launch uses a fresh temporary user-data-dir, removed on close;
 * the last test checks that none is left. Trust is per launch (`--ignore-certificate-errors-spki-list`); nothing is
 * written to the certificate store, the registry or any file outside the temporary directories.
 */
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type BrowserScenarioResult,
  type BrowserSpec,
  builtinScenarios,
  chromiumExpectations,
  createLabPki,
  type LabPki,
  runScenarioInBrowser,
} from '../src/index.js';

const E2E = process.env.DEVICELAB_E2E === '1';
const EDGE = process.env.DEVICELAB_E2E_EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const edge: BrowserSpec = {
  family: 'chromium',
  name: 'edge',
  executablePath: EDGE,
  headless: process.env.DEVICELAB_E2E_HEADED !== '1',
};
const browserDirs = () => readdirSync(tmpdir()).filter((name) => name.startsWith('devicelab-netlab-browser-'));

describe.skipIf(!E2E || !existsSync(EDGE))('e2e: netlab scenarios in Microsoft Edge', () => {
  let pki: LabPki;
  let dirsBefore: string[] = [];
  beforeAll(() => {
    pki = createLabPki();
    dirsBefore = browserDirs();
  });
  afterAll(() => pki?.dispose());

  for (const scenario of builtinScenarios) {
    describe(scenario.id, () => {
      let run: BrowserScenarioResult;
      beforeAll(async () => {
        run = await runScenarioInBrowser(scenario, edge, { pki });
      }, 120_000);

      it('ran in Edge', () => {
        expect(run.products.length).toBeGreaterThan(0);
        for (const product of run.products) expect(product).toMatch(/^Edg\/\d+\./);
      });

      for (const expectation of chromiumExpectations[scenario.id] ?? []) {
        it(expectation.name, () => {
          const result = run.results.find((r) => r.expectation === expectation.name);
          expect(result, 'result recorded').toBeDefined();
          expect(result?.problems, JSON.stringify(result?.observed)).toEqual([]);
        });
      }
    });
  }

  it('closed every browser it started and removed each user-data-dir', () => {
    expect(browserDirs().filter((d) => !dirsBefore.includes(d))).toEqual([]);
  });
});
