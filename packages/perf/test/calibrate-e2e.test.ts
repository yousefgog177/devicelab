/**
 * Opt-in real-browser test (DEVICELAB_E2E=1): a short version of the CPU suite in the installed Edge (or the browser
 * at DEVICELAB_CALIBRATE_BROWSER), then the same run under CDP throttling at rate 2 to check the scores respond.
 */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { runCalibration, WINDOWS_EDGE_PATH } from '../src/calibrate-runner.js';
import { CPU_CATEGORIES } from '../src/calibration.js';
import { validateCalibrationRecord } from '../src/calibration-record.js';

const browser = process.env.DEVICELAB_CALIBRATE_BROWSER ?? WINDOWS_EDGE_PATH;
const enabled = process.env.DEVICELAB_E2E === '1' && existsSync(browser);

const leftovers = async () => (await readdir(os.tmpdir())).filter((d) => d.startsWith('devicelab-calibrate-'));

describe.skipIf(!enabled)('calibration runner in a real browser (DEVICELAB_E2E=1)', () => {
  it('runs a short suite, writes a valid record, cleans up, and responds to CDP throttling', async () => {
    const before = new Set(await leftovers());
    const policy = { minRuns: 5, maxRuns: 8 };
    const lines: string[] = [];
    const r = await runCalibration({ executablePath: browser, scale: 0.3, policy, onProgress: (l) => lines.push(l) });
    expect(validateCalibrationRecord(r)).toEqual({ ok: true, errors: [] });
    expect(r.measuredPasses).toBeGreaterThanOrEqual(5);
    expect(r.host.cpu.length).toBeGreaterThan(0);
    const text = JSON.stringify(r).toLowerCase();
    expect(text).not.toContain(os.hostname().toLowerCase());
    const user = os.userInfo().username.toLowerCase();
    // A very short user name can occur inside ordinary words; then only its home-directory form is checked.
    if (user.length >= 4) expect(text).not.toContain(user);
    expect(text).not.toContain(`users\\\\${user}`);
    expect(text).not.toContain(os.tmpdir().toLowerCase().replace(/\\/g, '\\\\'));
    for (const w of Object.values(r.workloads)) expect(w.deterministic).toBe(true);
    for (const c of CPU_CATEGORIES) expect(r.categories[c].median).toBeGreaterThan(0);

    const t = await runCalibration({ executablePath: browser, scale: 0.3, policy, throttleRate: 2 });
    expect(t.shaping).toEqual({ mechanism: 'cdp:Emulation.setCPUThrottlingRate', rate: 2 });
    const ratio = r.combined.score / t.combined.score;
    // CDP throttling slows the renderer main thread by about the rate; allow for a busy machine.
    expect(ratio).toBeGreaterThan(1.4);
    expect(ratio).toBeLessThan(2.8);

    const after = (await leftovers()).filter((d) => !before.has(d));
    expect(after).toEqual([]);
    console.log(
      [
        ...lines,
        `host ${r.host.cpu}, ${r.host.logicalProcessors} logical, busy ${r.load.busyBefore}/${r.load.busyAfter}`,
        ...CPU_CATEGORIES.map(
          (c) =>
            `${c}: median ${r.categories[c].median} CI [${r.categories[c].ci95.join(', ')}] width ${(r.categories[c].ci95RelWidth * 100).toFixed(1)}% CV ${(r.categories[c].cv * 100).toFixed(1)}% ${r.categories[c].verdict}`,
        ),
        `combined ${r.combined.score} CI [${r.combined.ci95.join(', ')}]; throttled x2 combined ${t.combined.score} (ratio ${ratio.toFixed(2)})`,
      ].join('\n'),
    );
  }, 600_000);
});
