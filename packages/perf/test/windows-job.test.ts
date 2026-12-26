import { execFileSync, spawn } from 'node:child_process';
import { REASON_CODES } from '@devicelab/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyWindowsJob,
  type HelperOutput,
  helperRequestLine,
  type JobHelper,
  jobRequest,
  mapJobResults,
  notAppliedResults,
  parseHelperOutput,
  planResources,
  powershellPath,
  prepareWindowsJob,
  type ResourcePlan,
  type WindowsJobPlan,
} from '../src/index.js';
import { encodedHelperCommand, HELPER_BOOTSTRAP, HELPER_SOURCE, SOURCE_END } from '../src/windows-job-helper.js';

const GIB = 1024 ** 3;
const winHost = { os: 'windows', logicalProcessors: 24, memoryGB: 32 } as const;
const winPlan = (): ResourcePlan =>
  planResources({ logicalProcessors: 4, enforceGB: 1, cpu: { mode: 'rate', rate: 2 } }, winHost, { sessionId: 't' });

/** A successful helper answer for affinity 0xf, 1 GiB job memory and CPU rate 833. */
const okOutput = (over: Partial<HelperOutput['readback']> = {}): HelperOutput => ({
  ok: true,
  pid: 10,
  elevated: false,
  set: { affinity: 0, jobMemory: 0, cpuRate: 0 },
  assign: 0,
  readback: {
    limitFlags: 0x210,
    affinity: '0xf',
    jobMemoryLimit: GIB,
    processMemoryLimit: 0,
    cpuRateFlags: 5,
    cpuRate: 833,
    processAffinity: '0xf',
    systemAffinity: '0xffffff',
    inJob: true,
    ...over,
  },
  children: { found: 0, inJob: 0, assigned: 0, failed: [] },
});

describe('jobRequest and helperRequestLine (argument building)', () => {
  it('takes affinity, job memory and the hard CPU cap from the plan', () => {
    const plan = winPlan();
    expect(plan.windows).toMatchObject({
      affinityMask: '0xf',
      jobMemoryLimitBytes: GIB,
      cpuRateControl: { cpuRate: 833 },
    });
    const { request, skipped } = jobRequest(plan.windows as WindowsJobPlan);
    expect(request).toEqual({
      affinityMask: '0xf',
      jobMemoryLimitBytes: GIB,
      cpuRate: 833,
      assignExistingChildren: true,
    });
    expect(skipped).toEqual([]);
    expect(helperRequestLine(1234, request)).toBe(`apply pid=1234 affinity=0xf jobmem=${GIB} cpurate=833 children=1`);
  });

  it('adds a per-process memory limit when asked and can leave existing children alone', () => {
    const { request } = jobRequest({ steps: [], basicLimitFlags: [], cpuSetIndices: [] } as WindowsJobPlan, {
      processMemoryLimitBytes: 512 * 1024 ** 2,
      assignExistingChildren: false,
    });
    expect(helperRequestLine(7, request)).toBe('apply pid=7 procmem=536870912 children=0');
  });

  it('reports group affinity and the disk rate as not applied, and bad values as unknown-input', () => {
    const plan: WindowsJobPlan = {
      steps: [],
      basicLimitFlags: [],
      cpuSetIndices: [],
      affinityMask: '0x0',
      groupAffinity: [{ group: 1, mask: '0xff' }],
      cpuRateControl: { flags: [], cpuRate: 20000 },
      jobMemoryLimitBytes: -1,
      ioRateControl: { volume: 'C:', maxBandwidthBytesPerSec: 1e8, flags: [] },
    };
    const { request, skipped } = jobRequest(plan);
    expect(request).toEqual({ assignExistingChildren: true });
    expect(skipped.map((s) => [s.limit, s.status, s.reason?.code])).toEqual([
      ['affinity', 'unsupported', 'unknown-input'],
      ['group-affinity', 'unsupported', 'not-applied'],
      ['job-memory', 'unsupported', 'unknown-input'],
      ['cpu-rate', 'unsupported', 'unknown-input'],
      ['io-rate', 'unsupported', 'not-applied'],
    ]);
  });

  it('rejects a bad PID or value before anything runs', () => {
    expect(() => helperRequestLine(0, { assignExistingChildren: true })).toThrow(RangeError);
    expect(() => helperRequestLine(1.5, { assignExistingChildren: true })).toThrow(RangeError);
    expect(() => helperRequestLine(5, { cpuRate: 0, assignExistingChildren: true })).toThrow(RangeError);
    expect(() => helperRequestLine(5, { affinityMask: 'ff; rm', assignExistingChildren: true })).toThrow(RangeError);
  });

  it('builds a bootstrap short enough for -EncodedCommand and sends the C# source on stdin', () => {
    expect(encodedHelperCommand().length).toBeLessThan(4000);
    expect(Buffer.from(encodedHelperCommand(), 'base64').toString('utf16le')).toBe(HELPER_BOOTSTRAP);
    expect(HELPER_SOURCE.trimEnd().endsWith(SOURCE_END)).toBe(true);
    expect(HELPER_SOURCE).toContain('AssignProcessToJobObject');
    expect(HELPER_SOURCE).not.toMatch(/0x2000/); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE is never set
    expect(powershellPath({ SystemRoot: 'C:\\Windows' }, 'x64')).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
  });
});

describe('parseHelperOutput and mapJobResults (result mapping)', () => {
  const { request } = jobRequest(winPlan().windows as WindowsJobPlan);

  it('parses the last JSON line after ready', () => {
    expect(parseHelperOutput(`ready\r\n${JSON.stringify(okOutput())}\r\n`).ok).toBe(true);
    expect(parseHelperOutput('garbage')).toMatchObject({ ok: false, stage: 'helper' });
  });

  it('marks exact only when the read-back matches', () => {
    const r = mapJobResults(request, okOutput());
    expect(r.map((x) => [x.limit, x.field, x.status])).toEqual([
      ['affinity', 'performance.cores', 'exact'],
      ['job-memory', 'memory.enforceGB', 'exact'],
      ['cpu-rate', 'performance.cpuThrottle', 'exact'],
    ]);
    expect(r[0]?.observed).toEqual({ jobAffinity: '0xf', processAffinity: '0xf' });
    expect(r[2]?.observed).toEqual({ cpuRate: 833, hardCap: true, enabled: true });
  });

  it('a different read-back is approximate / readback-mismatch', () => {
    const r = mapJobResults(request, okOutput({ processAffinity: '0x3', jobMemoryLimit: GIB / 2, cpuRateFlags: 1 }));
    expect(r.every((x) => x.status === 'approximate' && x.reason?.code === 'readback-mismatch')).toBe(true);
    const out = mapJobResults(request, okOutput({ inJob: false }));
    expect(out[0]?.reason?.detail).toMatch(/not in the job/);
  });

  it('a limit the API refused is unsupported with the Win32 cause; access denied needs Administrator', () => {
    const out = okOutput();
    out.set = { affinity: 87, jobMemory: 5, cpuRate: 50 };
    const r = mapJobResults(request, out);
    expect(r.map((x) => [x.status, x.reason?.code])).toEqual([
      ['unsupported', 'host-limited'],
      ['unsupported', 'host-limited'],
      ['unsupported', 'not-applied'],
    ]);
    expect(r[1]?.reason?.detail).toMatch(/Administrator/);
  });

  it('a failed stage applies to every limit', () => {
    const denied = mapJobResults(request, { ok: false, pid: 4, stage: 'open-process', error: 5, elevated: false });
    expect(denied.map((x) => x.reason?.code)).toEqual(['host-limited', 'host-limited', 'host-limited']);
    expect(denied[0]?.reason?.detail).toMatch(/Administrator/);
    const gone = mapJobResults(request, { ok: false, pid: 4, stage: 'open-process', error: 87 });
    expect(gone[0]?.reason).toEqual({ code: 'not-applied', detail: 'process 4 not found (it exited)' });
    const nested = mapJobResults(request, { ok: false, stage: 'assign', assign: 5 });
    expect(nested[0]?.reason?.code).toBe('host-limited');
    for (const x of [...denied, ...gone, ...nested]) expect(REASON_CODES).toContain(x.reason?.code);
  });
});

describe('prepareWindowsJob with an injected helper', () => {
  const fake = (answer: string, sent: string[], disposed: { n: number }) => (): JobHelper => ({
    request: async (line) => {
      sent.push(line);
      return answer;
    },
    dispose: () => {
      disposed.n++;
    },
  });

  it('sends the request line for the PID and maps the answer', async () => {
    const sent: string[] = [];
    const disposed = { n: 0 };
    const job = prepareWindowsJob(winPlan(), {
      platform: 'win32',
      helper: fake(`ready\n${JSON.stringify(okOutput())}\n`, sent, disposed),
    });
    const h = await job.apply(10);
    expect(sent).toEqual([`apply pid=10 affinity=0xf jobmem=${GIB} cpurate=833 children=1`]);
    expect(h).toMatchObject({
      pid: 10,
      applied: true,
      lifetime: 'process-tree',
      killOnJobClose: false,
      elevated: false,
    });
    expect(h.results.every((r) => r.status === 'exact')).toBe(true);
    expect(h.notes.join(' ')).toMatch(/KILL_ON_JOB_CLOSE/);
    expect(disposed.n).toBe(1);
    job.dispose();
    await h.release();
    await h.release();
  });

  it('reports children that existed before the assignment', async () => {
    const out = okOutput();
    out.children = { found: 3, inJob: 0, assigned: 2, failed: [{ pid: 99, stage: 'assign', error: 5 }] };
    const h = await prepareWindowsJob(winPlan(), {
      platform: 'win32',
      helper: fake(JSON.stringify(out), [], { n: 0 }),
    }).apply(10);
    expect(h.children?.failed).toHaveLength(1);
    expect(h.notes.join(' ')).toMatch(/3 child process\(es\) existed before the assignment: 2 assigned/);
  });

  it('a helper that throws or was disposed gives unsupported results, never an exception', async () => {
    const throwing = prepareWindowsJob(winPlan(), {
      platform: 'win32',
      helper: () => ({
        request: async () => {
          throw new Error('spawn powershell ENOENT');
        },
        dispose: () => undefined,
      }),
    });
    const h = await throwing.apply(10);
    expect(h.applied).toBe(false);
    expect(h.results.every((r) => r.status === 'unsupported' && r.reason?.detail?.includes('ENOENT'))).toBe(true);
    const disposed = prepareWindowsJob(winPlan(), { platform: 'win32', helper: fake('{}', [], { n: 0 }) });
    disposed.dispose();
    expect((await disposed.apply(10)).results.every((r) => r.status === 'unsupported')).toBe(true);
  });
});

describe('not applied off Windows', () => {
  it('Linux: the cgroup scope plan is not executed', async () => {
    const plan = planResources(
      { logicalProcessors: 4, enforceGB: 2 },
      { os: 'linux', logicalProcessors: 8, memoryGB: 16, cgroupDelegation: true },
      { sessionId: 'x' },
    );
    let started = 0;
    const h = await applyWindowsJob(5, plan, {
      platform: 'linux',
      helper: () => {
        started++;
        throw new Error('must not start');
      },
    });
    expect(started).toBe(0);
    expect(h.applied).toBe(false);
    expect(h.results.map((r) => [r.field, r.via, r.status, r.reason?.code])).toEqual([
      ['performance.cores', 'cgroup:cpuset.cpus', 'unsupported', 'not-applied'],
      ['memory.enforceGB', 'cgroup:memory.max', 'unsupported', 'not-applied'],
    ]);
    expect(h.results[0]?.reason?.detail).toMatch(/cgroup scope plan is data and is not executed/);
    expect(notAppliedResults(plan, 'linux')).toEqual(h.results);
  });

  it('macOS: keeps the plan reason (per-session VMs)', () => {
    const plan = planResources(
      { logicalProcessors: 4 },
      { os: 'macos', logicalProcessors: 8, memoryGB: 16 },
      {
        sessionId: 'x',
      },
    );
    expect(notAppliedResults(plan, 'darwin')).toEqual([
      expect.objectContaining({
        field: 'performance.cores',
        status: 'unsupported',
        reason: expect.objectContaining({ code: 'no-mechanism' }),
      }),
    ]);
  });

  it('a Windows plan on another OS is not applied', () => {
    const r = notAppliedResults(winPlan(), 'linux');
    expect(r.map((x) => [x.limit, x.status, x.reason?.detail])).toEqual([
      ['affinity', 'unsupported', 'planned for a Windows host; this process runs on linux'],
      ['job-memory', 'unsupported', 'planned for a Windows host; this process runs on linux'],
      ['cpu-rate', 'unsupported', 'planned for a Windows host; this process runs on linux'],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Windows only: a real job object on a harmless child process (no elevation; the child is killed afterwards).

const children: Array<ReturnType<typeof spawn>> = [];
afterEach(() => {
  for (const c of children.splice(0)) {
    if (c.pid !== undefined && c.exitCode === null) {
      try {
        execFileSync('taskkill', ['/T', '/F', '/PID', String(c.pid)], { stdio: 'ignore' });
      } catch {
        c.kill();
      }
    }
  }
});

/** Starts `node -e <code>`; resolves once spawned, with the first stdout line when `firstLine` is set. */
async function startChild(code: string, firstLine = false): Promise<{ pid: number; line?: string }> {
  const c = spawn(process.execPath, ['-e', code], { stdio: ['ignore', firstLine ? 'pipe' : 'ignore', 'ignore'] });
  children.push(c);
  await new Promise((resolve, reject) => {
    c.once('spawn', resolve);
    c.once('error', reject);
  });
  if (!firstLine) return { pid: c.pid as number };
  const line = await new Promise<string>((resolve) => {
    let buf = '';
    c.stdout?.on('data', (d: Buffer) => {
      buf += d.toString();
      const i = buf.indexOf('\n');
      if (i >= 0) resolve(buf.slice(0, i).trim());
    });
  });
  return { pid: c.pid as number, line };
}

/** Process affinity masks read independently of the helper (PowerShell Get-Process), as BigInt. */
function affinityOf(pids: number[]): bigint[] {
  const out = execFileSync(
    powershellPath(),
    ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pids.join(',')}).ProcessorAffinity.ToInt64()`],
    { encoding: 'utf8' },
  );
  return out
    .trim()
    .split(/\r?\n/)
    .map((l) => BigInt(l.trim()));
}

describe.skipIf(process.platform !== 'win32')('Windows job object on a real process', () => {
  it('applies affinity, job memory and a hard CPU cap, reads them back, and they outlive the helper', async () => {
    const { pid } = await startChild('setInterval(() => {}, 1000)');
    const plan = winPlan();
    const h = await applyWindowsJob(pid, plan);
    expect(h.applied).toBe(true);
    expect(h.results.map((r) => [r.limit, r.status])).toEqual([
      ['affinity', 'exact'],
      ['job-memory', 'exact'],
      ['cpu-rate', 'exact'],
    ]);
    expect(h.results[0]?.observed).toEqual({ jobAffinity: '0xf', processAffinity: '0xf' });
    expect(h.results[1]?.observed).toBe(GIB);
    expect(h.results[2]?.observed).toEqual({ cpuRate: 833, hardCap: true, enabled: true });
    // The helper has exited and closed its handle: the process keeps the job and its limits.
    expect(affinityOf([pid])).toEqual([0xfn]);
    await h.release();
  }, 30_000);

  it('a child started after the assignment inherits the job; a per-process memory limit applies too', async () => {
    const code = [
      "const { spawn } = require('node:child_process');",
      'process.stdin.resume();',
      "setTimeout(() => { const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "  console.log('grandchild ' + g.pid); }, 1500);",
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const c = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(c);
    await new Promise((resolve) => c.once('spawn', resolve));
    const grandchild = new Promise<number>((resolve) => {
      let buf = '';
      c.stdout?.on('data', (d: Buffer) => {
        buf += d.toString();
        const m = /grandchild (\d+)/.exec(buf);
        if (m) resolve(Number(m[1]));
      });
    });
    const plan: ResourcePlan = {
      host: 'windows',
      cpus: [0, 1],
      cdp: {},
      entries: [],
      windows: { steps: [], basicLimitFlags: [], cpuSetIndices: [0, 1], affinityMask: '0x3' },
    };
    const job = prepareWindowsJob(plan, { platform: 'win32' });
    const h = await job.apply(c.pid as number);
    expect(h.results).toEqual([expect.objectContaining({ limit: 'affinity', status: 'exact' })]);
    const g = await grandchild;
    expect(affinityOf([c.pid as number, g])).toEqual([0x3n, 0x3n]);

    // Per-process committed memory (JOB_OBJECT_LIMIT_PROCESS_MEMORY) on a fresh process.
    const { pid } = await startChild('setInterval(() => {}, 1000)');
    const pm = await prepareWindowsJob(
      { ...plan, windows: { ...(plan.windows as WindowsJobPlan), affinityMask: '0x1' } },
      { platform: 'win32', processMemoryLimitBytes: 512 * 1024 ** 2 },
    ).apply(pid);
    expect(pm.results.map((r) => [r.limit, r.status, r.observed])).toEqual([
      ['affinity', 'exact', { jobAffinity: '0x1', processAffinity: '0x1' }],
      ['process-memory', 'exact', 512 * 1024 ** 2],
    ]);
  }, 30_000);

  it('a process that does not exist is reported, not thrown', async () => {
    const { pid } = await startChild('process.exit(0)');
    await new Promise((r) => setTimeout(r, 300));
    const h = await applyWindowsJob(pid, winPlan());
    expect(h.applied).toBe(false);
    expect(h.results.every((r) => r.status === 'unsupported')).toBe(true);
  }, 30_000);
});
