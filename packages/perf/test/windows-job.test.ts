import { execFileSync, spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { REASON_CODES } from '@devicelab/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyWindowsJob,
  environmentEntries,
  type HelperOutput,
  helperLaunchLine,
  helperRequestLine,
  type JobHelper,
  jobRequest,
  mapJobResults,
  notAppliedResults,
  parseHelperOutput,
  planResources,
  powershellPath,
  prepareWindowsJob,
  processesOutside,
  quoteWindowsArg,
  type ResourcePlan,
  type WindowsJobPlan,
  windowsCommandLine,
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
    expect(HELPER_SOURCE).toContain('ATTR_JOB_LIST = 0x2000D');
    expect(HELPER_SOURCE).toContain('CREATE_SUSPENDED');
    expect(HELPER_SOURCE).not.toMatch(/0x2000(?![0-9a-f])/i); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE is never set
    expect(powershellPath({ SystemRoot: 'C:\\Windows' }, 'x64')).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
  });
});

describe('helperLaunchLine (starting the process inside the job)', () => {
  const decode = (line: string, key: string) => {
    const t = line.split(' ').find((x) => x.startsWith(`${key}=`));
    return t === undefined ? undefined : Buffer.from(t.slice(key.length + 1), 'base64').toString('utf8');
  };

  it('quotes arguments the way Node spawn (libuv) does, so the C runtime parses them back unchanged', () => {
    expect(quoteWindowsArg('--headless')).toBe('--headless');
    expect(quoteWindowsArg('')).toBe('""');
    expect(quoteWindowsArg('C:\\Program Files (x86)\\Microsoft\\Edge\\msedge.exe')).toBe(
      '"C:\\Program Files (x86)\\Microsoft\\Edge\\msedge.exe"',
    );
    expect(quoteWindowsArg('a "b" c')).toBe('"a \\"b\\" c"');
    expect(quoteWindowsArg('dir with space\\')).toBe('"dir with space\\\\"');
    expect(quoteWindowsArg('x\\\\"y z')).toBe('"x\\\\\\\\\\"y z"');
    expect(windowsCommandLine('C:\\a b\\x.exe', ['--user-data-dir=C:\\t\\u d', '--flag'])).toBe(
      '"C:\\a b\\x.exe" "--user-data-dir=C:\\t\\u d" --flag',
    );
  });

  it('builds the environment block like Node: merged, undefined removed, sorted case-insensitively', () => {
    expect(
      environmentEntries({ Path: 'C:\\w', b: '1', TEMP: 'x' }, { A: '2', TEMP: undefined, path: 'C:\\p' }),
    ).toEqual(['A=2', 'b=1', 'path=C:\\p']);
  });

  it('carries the limits, the stdio mode and the base64 executable, command line, cwd and environment', () => {
    const { request } = jobRequest(winPlan().windows as WindowsJobPlan);
    const line = helperLaunchLine(
      {
        executable: 'C:\\E dge\\msedge.exe',
        args: ['--remote-debugging-pipe', 'a b'],
        transport: 'pipe',
        cwd: 'C:\\w',
      },
      request,
      { Z: 'z', A: 'ä' },
    );
    expect(line.startsWith(`launch affinity=0xf jobmem=${GIB} cpurate=833 stdio=pipe exe=`)).toBe(true);
    expect(line).not.toMatch(/children=/);
    expect(line.split(' ').every((t) => /^[a-z]+(=[A-Za-z0-9+/=x]*)?$/.test(t))).toBe(true);
    expect(decode(line, 'exe')).toBe('C:\\E dge\\msedge.exe');
    expect(decode(line, 'cmd')).toBe('"C:\\E dge\\msedge.exe" --remote-debugging-pipe "a b"');
    expect(decode(line, 'cwd')).toBe('C:\\w');
    expect(decode(line, 'env')).toBe('A=ä\0Z=z');
    const ws = helperLaunchLine({ executable: 'x.exe', args: [], transport: 'websocket' }, request, {});
    expect(ws).toMatch(/ stdio=std /);
    expect(decode(ws, 'cwd')).toBeUndefined();
    expect(() => helperLaunchLine({ executable: '', args: [], transport: 'pipe' }, request)).toThrow(RangeError);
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
    const notCreated = mapJobResults(request, { ok: false, stage: 'create-process', error: 2 });
    expect(notCreated[0]?.reason).toEqual({ code: 'not-applied', detail: 'CreateProcessW failed: Win32 error 2' });
  });

  it('a process outside the job is never exact: every limit is approximate and the reason names the processes', () => {
    const check = {
      root: 10,
      processes: 4,
      outside: [
        { pid: 31, name: 'msedge.exe', affinity: '0xffffff' },
        { pid: 32, name: 'msedge.exe', error: 5 },
      ],
    };
    const r = mapJobResults(request, okOutput(), check);
    expect(r.map((x) => [x.limit, x.status, x.reason?.code])).toEqual([
      ['affinity', 'approximate', 'readback-mismatch'],
      ['job-memory', 'approximate', 'readback-mismatch'],
      ['cpu-rate', 'approximate', 'readback-mismatch'],
    ]);
    expect(r[0]?.reason?.detail).toBe(
      '2 browser process(es) outside the job: msedge.exe pid 31 (affinity 0xffffff), msedge.exe pid 32 (not checked: Win32 error 5)',
    );
    expect(r[0]?.observed).toEqual({ jobAffinity: '0xf', processAffinity: '0xf' });
    expect(r[0]?.outside).toEqual(check.outside);
    expect(mapJobResults(request, okOutput(), { processes: 4, outside: [] }).every((x) => x.status === 'exact')).toBe(
      true,
    );
  });

  it('children the PID path could not assign count as outside; ones that had exited do not', () => {
    const out = okOutput();
    out.children = {
      found: 3,
      inJob: 0,
      assigned: 1,
      failed: [
        { pid: 40, name: 'msedge.exe', stage: 'assign', error: 5 },
        { pid: 41, name: 'msedge.exe', stage: 'open-process', error: 87 },
      ],
    };
    expect(processesOutside(out)).toEqual([{ pid: 40, name: 'msedge.exe', stage: 'assign', error: 5 }]);
    const r = mapJobResults(request, out);
    expect(r.every((x) => x.status === 'approximate')).toBe(true);
    expect(r[0]?.reason?.detail).toBe(
      '1 browser process(es) outside the job: msedge.exe pid 40 (not assigned: Win32 error 5)',
    );
    // A later check that finds the same process merges with it (listed once).
    expect(
      processesOutside(out, { processes: 2, outside: [{ pid: 40, name: 'msedge.exe', affinity: '0xff' }] }),
    ).toEqual([{ pid: 40, name: 'msedge.exe', stage: 'assign', error: 5, affinity: '0xff' }]);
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
    expect(h.via).toBe('pid');
    expect(h.notes.join(' ')).toMatch(/KILL_ON_JOB_CLOSE/);
    expect(h.notes.join(' ')).toMatch(/assigned by PID/);
    // The helper keeps the job handle (for the membership check) until released.
    expect(disposed.n).toBe(0);
    await h.release();
    await h.release();
    job.dispose();
    expect(disposed.n).toBe(1);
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
    expect(h.results.every((r) => r.status === 'approximate' && r.reason?.detail?.includes('pid 99'))).toBe(true);
  });

  it('verify() asks the helper for the membership check and updates the results', async () => {
    const sent: string[] = [];
    const answers = [
      JSON.stringify(okOutput()),
      JSON.stringify({
        ok: true,
        check: { root: 10, processes: 3, outside: [{ pid: 12, name: 'x.exe', affinity: '0xff' }] },
      }),
    ];
    const h = await prepareWindowsJob(winPlan(), {
      platform: 'win32',
      helper: () => ({
        request: async (line) => {
          sent.push(line);
          return answers.shift() ?? '';
        },
        dispose: () => undefined,
      }),
    }).apply(10);
    expect(h.results.every((r) => r.status === 'exact')).toBe(true);
    const check = await h.verify();
    expect(sent[1]).toBe('check');
    expect(check?.outside).toEqual([{ pid: 12, name: 'x.exe', affinity: '0xff' }]);
    expect(h.check).toEqual(check);
    expect(h.results.map((r) => r.status)).toEqual(['approximate', 'approximate', 'approximate']);
    expect(h.results[0]?.reason?.detail).toMatch(/x\.exe pid 12 \(affinity 0xff\)/);
    // No answer: the results stay, a note says why.
    await h.verify();
    expect(h.notes.at(-1)).toMatch(/membership check did not run/);
    await h.release();
    expect(await h.verify()).toEqual(check);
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

describe('prepareWindowsJob.launch with an injected helper', () => {
  /** A helper that launches like the real one: streams, the launch answer, the process exit, check and kill. */
  function launchingHelper(answer: HelperOutput, sent: string[], extra: Partial<JobHelper> = {}) {
    let exit: (code: number | null) => void = () => undefined;
    const streams = { toBrowser: new PassThrough(), fromBrowser: new PassThrough(), stderr: new PassThrough() };
    const helper: JobHelper = {
      streams,
      processExit: new Promise((resolve) => {
        exit = resolve;
      }),
      request: async (line) => {
        sent.push(line.split(' ')[0] as string);
        if (line.startsWith('launch')) return `ready\n${JSON.stringify(answer)}\n`;
        if (line === 'kill') {
          exit(1);
          return '{"ok":true,"kill":0}';
        }
        if (line === 'check')
          return JSON.stringify({ ok: true, check: { root: answer.pid, processes: 5, outside: [] } });
        if (line.startsWith('apply')) return JSON.stringify(okOutput());
        return '';
      },
      dispose: () => undefined,
      ...extra,
    };
    return { helper, streams };
  }
  const spec = { executable: 'C:\\b\\msedge.exe', args: ['--remote-debugging-pipe'], transport: 'pipe' as const };

  it('starts the process inside the job: the pipe and stderr pass through, kill ends the job, results are exact', async () => {
    const sent: string[] = [];
    const { children: _none, ...launched } = okOutput();
    const { helper, streams } = launchingHelper({ ...launched, pid: 77, via: 'job-list' }, sent);
    const job = prepareWindowsJob(winPlan(), { platform: 'win32', helper: () => helper });
    expect(job.canLaunch).toBe(true);
    const r = await job.launch(spec);
    if (!r.ok) throw new Error(r.error);
    expect(sent).toEqual(['launch']);
    expect(r.process.pid).toBe(77);
    expect(r.process.pipe?.toBrowser).toBe(streams.toBrowser);
    expect(r.process.pipe?.fromBrowser).toBe(streams.fromBrowser);
    expect(r.process.stderr).toBe(streams.stderr);
    expect(r.handle).toMatchObject({ pid: 77, applied: true, via: 'job-list', killOnJobClose: false });
    expect(r.handle.results.map((x) => [x.limit, x.status])).toEqual([
      ['affinity', 'exact'],
      ['job-memory', 'exact'],
      ['cpu-rate', 'exact'],
    ]);
    expect(r.handle.notes[0]).toMatch(/PROC_THREAD_ATTRIBUTE_JOB_LIST/);
    expect((await r.handle.verify())?.processes).toBe(5);
    expect(r.handle.results.every((x) => x.status === 'exact')).toBe(true);
    r.process.kill();
    expect(await r.process.exited).toEqual({ code: 1, signal: null });
    expect(sent).toEqual(['launch', 'check', 'kill']);
    // One job per helper: a second launch or apply is refused.
    expect(await job.launch(spec)).toMatchObject({ ok: false, error: 'the job is already applied' });
    expect((await job.apply(5)).applied).toBe(false);
    await r.handle.release();
  });

  it('the websocket transport gets stderr only', async () => {
    const { helper, streams } = launchingHelper({ ...okOutput(), pid: 78, via: 'suspended-assign' }, []);
    const r = await prepareWindowsJob(winPlan(), { platform: 'win32', helper: () => helper }).launch({
      ...spec,
      transport: 'websocket',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.process.pipe).toBeUndefined();
    expect(streams.toBrowser.destroyed).toBe(true);
    expect(r.handle.notes[0]).toMatch(/assigned before its first instruction/);
    r.process.kill();
    await r.process.exited;
  });

  it('a failed launch starts nothing and leaves the job for apply(pid); without streams it is not tried', async () => {
    const sent: string[] = [];
    const { helper } = launchingHelper({ ok: false, stage: 'create-process', error: 2 }, sent);
    const job = prepareWindowsJob(winPlan(), { platform: 'win32', helper: () => helper });
    expect(await job.launch(spec)).toEqual({ ok: false, error: 'create-process (Win32 error 2)' });
    const h = await job.apply(10);
    expect(sent).toEqual(['launch', 'apply']);
    expect(h).toMatchObject({ applied: true, via: 'pid' });

    const plain = prepareWindowsJob(winPlan(), {
      platform: 'win32',
      helper: () => ({ request: async () => JSON.stringify(okOutput()), dispose: () => undefined }),
    });
    expect(await plain.launch(spec)).toEqual({ ok: false, error: 'the job helper cannot pass the process stdio' });
    expect(prepareWindowsJob(winPlan(), { platform: 'linux' }).canLaunch).toBe(false);
  });
});

describe('not applied off Windows', () => {
  it('Linux: the Windows job executor leaves a cgroup scope plan to the Linux executor', async () => {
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
    expect(h.results[0]?.reason?.detail).toMatch(
      /does not apply a Linux plan; the cgroup scope is applied by prepareLinuxScope/,
    );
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
/** Processes started by a test without a ChildProcess object (launched by the helper, grandchildren). */
const pids: number[] = [];
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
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
  for (const pid of pids.splice(0)) {
    if (alive(pid)) {
      try {
        execFileSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' });
      } catch {
        // exited meanwhile
      }
    }
  }
});

/** Node code for a child that starts a grandchild at once and prints its PID on stderr; with `echo`, fd 3 to fd 4. */
const SPAWNS_AT_ONCE = [
  "const { spawn } = require('node:child_process');",
  "const fs = require('node:fs');",
  "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
  "process.stderr.write('grandchild ' + g.pid + ' ' + (process.env.DEVICELAB_JOB_TEST || '') + '\\n');",
  "if (process.argv[1] === 'echo') fs.createReadStream(null, { fd: 3 }).on('data', (d) => fs.writeSync(4, 'echo:' + d));",
  'setInterval(() => {}, 1000);',
].join('\n');

const affinityPlan = (mask: string): ResourcePlan => ({
  host: 'windows',
  cpus: [0, 1],
  cdp: {},
  entries: [],
  windows: { steps: [], basicLimitFlags: [], cpuSetIndices: [0, 1], affinityMask: mask },
});

/** Resolves with the first stderr line matching `grandchild <pid> <env>`. */
function grandchildFrom(stream: NodeJS.ReadableStream): Promise<{ pid: number; env: string }> {
  return new Promise((resolve) => {
    let buf = '';
    stream.on('data', (d: Buffer | string) => {
      buf += d.toString();
      const m = /grandchild (\d+) ?(\S*)/.exec(buf);
      if (m) resolve({ pid: Number(m[1]), env: m[2] ?? '' });
    });
  });
}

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
    // Once the helper is stopped and its handle closed, the process keeps the job and its limits.
    await h.release();
    await new Promise((r) => setTimeout(r, 300));
    expect(affinityOf([pid])).toEqual([0xfn]);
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
    expect((await h.verify())?.outside).toEqual([]);
    await h.release();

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
    await pm.release();
  }, 30_000);

  it('launch: the process starts inside the job, so a grandchild it starts at once inherits it; pipe and stderr pass through', async () => {
    const job = prepareWindowsJob(affinityPlan('0x3'), { platform: 'win32' });
    await job.ready;
    const r = await job.launch({
      executable: process.execPath,
      args: ['-e', SPAWNS_AT_ONCE, 'echo'],
      transport: 'pipe',
      env: { DEVICELAB_JOB_TEST: 'passed' },
    });
    if (!r.ok) throw new Error(r.error);
    pids.push(r.process.pid);
    const grandchild = await grandchildFrom(r.process.stderr);
    pids.push(grandchild.pid);
    expect(grandchild.env).toBe('passed');
    expect(['job-list', 'suspended-assign']).toContain(r.handle.via);
    expect(r.handle.results).toEqual([expect.objectContaining({ limit: 'affinity', status: 'exact' })]);
    // Read independently of the helper: the child and the grandchild it started before anyone could assign it.
    expect(affinityOf([r.process.pid, grandchild.pid])).toEqual([0x3n, 0x3n]);
    const check = await r.handle.verify();
    expect(check).toMatchObject({ root: r.process.pid, processes: 2, outside: [] });
    expect(r.handle.results[0]?.status).toBe('exact');
    // The debugging-pipe fds: fd 3 to the process, fd 4 back.
    const echoed = new Promise<string>((resolve) =>
      r.process.pipe?.fromBrowser.once('data', (d) => resolve(String(d))),
    );
    r.process.pipe?.toBrowser.write('ping');
    expect(await echoed).toBe('echo:ping');
    // kill ends the job: the grandchild too.
    r.process.kill();
    expect(await r.process.exited).toEqual({ code: 1, signal: null });
    await new Promise((res) => setTimeout(res, 300));
    expect(alive(grandchild.pid)).toBe(false);
    await r.handle.release();
  }, 30_000);

  it('launch with stderr only (websocket transport); a missing executable fails and the job still applies by PID', async () => {
    const job = prepareWindowsJob(affinityPlan('0x1'), { platform: 'win32' });
    const missing = await job.launch({
      executable: 'C:\\devicelab-missing\\nothing.exe',
      args: [],
      transport: 'websocket',
    });
    expect(missing).toEqual({ ok: false, error: 'create-process (Win32 error 3)' });
    const { pid } = await startChild('setInterval(() => {}, 1000)');
    const h = await job.apply(pid);
    expect(h).toMatchObject({ applied: true, via: 'pid' });
    await h.release();

    const ws = prepareWindowsJob(affinityPlan('0x1'), { platform: 'win32' });
    const r = await ws.launch({ executable: process.execPath, args: ['-e', SPAWNS_AT_ONCE], transport: 'websocket' });
    if (!r.ok) throw new Error(r.error);
    pids.push(r.process.pid);
    expect(r.process.pipe).toBeUndefined();
    const g = await grandchildFrom(r.process.stderr);
    pids.push(g.pid);
    expect(affinityOf([r.process.pid, g.pid])).toEqual([0x1n, 0x1n]);
    r.process.kill();
    await r.process.exited;
    await r.handle.release();
  }, 30_000);

  it('the PID path: a grandchild started before the assignment stays outside, and the results say so', async () => {
    const c = spawn(process.execPath, ['-e', SPAWNS_AT_ONCE], { stdio: ['ignore', 'ignore', 'pipe'] });
    children.push(c);
    const g = await grandchildFrom(c.stderr as NodeJS.ReadableStream);
    pids.push(g.pid);
    const h = await prepareWindowsJob(affinityPlan('0x3'), { platform: 'win32', assignExistingChildren: false }).apply(
      c.pid as number,
    );
    expect(h.results[0]?.status).toBe('exact');
    const check = await h.verify();
    expect(check?.outside).toEqual([expect.objectContaining({ pid: g.pid, name: 'node.exe' })]);
    expect(h.results[0]).toMatchObject({
      status: 'approximate',
      reason: {
        code: 'readback-mismatch',
        detail: expect.stringMatching(new RegExp(`node\\.exe pid ${g.pid} \\(affinity 0x`)),
      },
    });
    await h.release();
  }, 30_000);

  it('a process that does not exist is reported, not thrown', async () => {
    const { pid } = await startChild('process.exit(0)');
    await new Promise((r) => setTimeout(r, 300));
    const h = await applyWindowsJob(pid, winPlan());
    expect(h.applied).toBe(false);
    expect(h.results.every((r) => r.status === 'unsupported')).toBe(true);
  }, 30_000);
});
