/**
 * The Win32 side of the Windows job executor (windows-job.ts): a C# P/Invoke helper compiled by Windows PowerShell's
 * `Add-Type` at run time, so no native addon, no npm dependency and no install is needed. The script reads one
 * request line from stdin (`apply ...`), runs it and writes one JSON line to stdout.
 *
 * Request line: space-separated `key=value` tokens after the action, e.g.
 * `apply pid=1234 affinity=0xff jobmem=8589934592 cpurate=2500 children=1`.
 */

/** C# 5 (Windows PowerShell 5.1 compiles with the .NET Framework compiler): no interpolation, no `out var`. */
const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

public static class DevicelabJob {
  [StructLayout(LayoutKind.Sequential)]
  struct BASIC {
    public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit;
    public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IOC { public ulong A, B, C, D, E, F; }
  [StructLayout(LayoutKind.Sequential)]
  struct EXT {
    public BASIC Basic; public IOC Io; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct RATE { public uint ControlFlags; public uint CpuRate; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PE32 {
    public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID;
    public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase;
    public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int cls, ref EXT info, uint len);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int cls, ref RATE info, uint len);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool QueryInformationJobObject(IntPtr job, int cls, out EXT info, uint len, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool QueryInformationJobObject(IntPtr job, int cls, out RATE info, uint len, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool IsProcessInJob(IntPtr proc, IntPtr job, out bool result);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetProcessAffinityMask(IntPtr proc, out UIntPtr procMask, out UIntPtr sysMask);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool Process32FirstW(IntPtr snap, ref PE32 entry);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool Process32NextW(IntPtr snap, ref PE32 entry);

  const int EXTENDED = 9, CPU_RATE = 15;
  const uint AFFINITY = 0x10, PROCESS_MEMORY = 0x100, JOB_MEMORY = 0x200;
  const uint RATE_ENABLE = 0x1, RATE_HARD_CAP = 0x4;
  // PROCESS_TERMINATE | PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION: what AssignProcessToJobObject needs.
  const uint PROC_ACCESS = 0x0001 | 0x0100 | 0x1000;

  static Dictionary<string, string> Parse(string[] tokens) {
    var d = new Dictionary<string, string>();
    for (int i = 1; i < tokens.Length; i++) {
      int eq = tokens[i].IndexOf('=');
      if (eq > 0) d[tokens[i].Substring(0, eq)] = tokens[i].Substring(eq + 1);
    }
    return d;
  }
  static string Get(Dictionary<string, string> d, string k) { string v; return d.TryGetValue(k, out v) ? v : null; }
  static string Hex(ulong v) { return "\"0x" + v.ToString("x") + "\""; }
  static int Err() { return Marshal.GetLastWin32Error(); }

  public static string Run(string line) {
    if (line == null) return "{\"ok\":false,\"stage\":\"input\",\"error\":0}";
    string[] tokens = line.Trim().Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
    if (tokens.Length == 0) return "{\"ok\":false,\"stage\":\"input\",\"error\":0}";
    var a = Parse(tokens);
    if (tokens[0] == "apply") return Apply(a);
    return "{\"ok\":false,\"stage\":\"input\",\"error\":0}";
  }

  static bool Elevated() {
    try { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); }
    catch { return false; }
  }

  static string Apply(Dictionary<string, string> a) {
    var o = new StringBuilder();
    uint pid = uint.Parse(Get(a, "pid"), CultureInfo.InvariantCulture);
    string aff = Get(a, "affinity");
    string jobmem = Get(a, "jobmem");
    string procmem = Get(a, "procmem");
    string cpurate = Get(a, "cpurate");
    bool children = Get(a, "children") == "1";
    o.Append("{\"pid\":" + pid + ",\"elevated\":" + (Elevated() ? "true" : "false"));

    IntPtr proc = OpenProcess(PROC_ACCESS, false, pid);
    if (proc == IntPtr.Zero) { o.Append(",\"ok\":false,\"stage\":\"open-process\",\"error\":" + Err() + "}"); return o.ToString(); }
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) {
      o.Append(",\"ok\":false,\"stage\":\"create-job\",\"error\":" + Err() + "}"); CloseHandle(proc); return o.ToString();
    }
    try {
      // Limits are added one at a time (cumulative flags), so a failure is attributed to the limit that caused it.
      var ext = new EXT();
      uint flags = 0;
      o.Append(",\"set\":{");
      var parts = new List<string>();
      if (aff != null) {
        var trial = ext; trial.Basic.LimitFlags = flags | AFFINITY;
        trial.Basic.Affinity = new UIntPtr(ulong.Parse(aff.Replace("0x", ""), NumberStyles.HexNumber));
        bool ok = SetInformationJobObject(job, EXTENDED, ref trial, (uint)Marshal.SizeOf(typeof(EXT)));
        parts.Add("\"affinity\":" + (ok ? 0 : Err()));
        if (ok) { ext = trial; flags = trial.Basic.LimitFlags; }
      }
      if (jobmem != null) {
        var trial = ext; trial.Basic.LimitFlags = flags | JOB_MEMORY;
        trial.JobMemoryLimit = new UIntPtr(ulong.Parse(jobmem, CultureInfo.InvariantCulture));
        bool ok = SetInformationJobObject(job, EXTENDED, ref trial, (uint)Marshal.SizeOf(typeof(EXT)));
        parts.Add("\"jobMemory\":" + (ok ? 0 : Err()));
        if (ok) { ext = trial; flags = trial.Basic.LimitFlags; }
      }
      if (procmem != null) {
        var trial = ext; trial.Basic.LimitFlags = flags | PROCESS_MEMORY;
        trial.ProcessMemoryLimit = new UIntPtr(ulong.Parse(procmem, CultureInfo.InvariantCulture));
        bool ok = SetInformationJobObject(job, EXTENDED, ref trial, (uint)Marshal.SizeOf(typeof(EXT)));
        parts.Add("\"processMemory\":" + (ok ? 0 : Err()));
        if (ok) { ext = trial; flags = trial.Basic.LimitFlags; }
      }
      if (cpurate != null) {
        var rate = new RATE();
        rate.ControlFlags = RATE_ENABLE | RATE_HARD_CAP;
        rate.CpuRate = uint.Parse(cpurate, CultureInfo.InvariantCulture);
        bool ok = SetInformationJobObject(job, CPU_RATE, ref rate, (uint)Marshal.SizeOf(typeof(RATE)));
        parts.Add("\"cpuRate\":" + (ok ? 0 : Err()));
      }
      o.Append(string.Join(",", parts.ToArray()) + "}");

      bool assigned = AssignProcessToJobObject(job, proc);
      o.Append(",\"assign\":" + (assigned ? 0 : Err()));
      if (!assigned) { o.Append(",\"ok\":false,\"stage\":\"assign\"}"); return o.ToString(); }

      // Read-back: the job's limits and the process's effective affinity.
      o.Append(",\"readback\":{");
      var rb = new List<string>();
      EXT q;
      if (QueryInformationJobObject(job, EXTENDED, out q, (uint)Marshal.SizeOf(typeof(EXT)), IntPtr.Zero)) {
        rb.Add("\"limitFlags\":" + q.Basic.LimitFlags);
        rb.Add("\"affinity\":" + Hex(q.Basic.Affinity.ToUInt64()));
        rb.Add("\"jobMemoryLimit\":" + q.JobMemoryLimit.ToUInt64());
        rb.Add("\"processMemoryLimit\":" + q.ProcessMemoryLimit.ToUInt64());
      } else rb.Add("\"extendedError\":" + Err());
      RATE r;
      if (QueryInformationJobObject(job, CPU_RATE, out r, (uint)Marshal.SizeOf(typeof(RATE)), IntPtr.Zero)) {
        rb.Add("\"cpuRateFlags\":" + r.ControlFlags);
        rb.Add("\"cpuRate\":" + r.CpuRate);
      } else rb.Add("\"cpuRateError\":" + Err());
      UIntPtr pm, sm;
      if (GetProcessAffinityMask(proc, out pm, out sm)) {
        rb.Add("\"processAffinity\":" + Hex(pm.ToUInt64()));
        rb.Add("\"systemAffinity\":" + Hex(sm.ToUInt64()));
      } else rb.Add("\"processAffinityError\":" + Err());
      bool inJob;
      if (IsProcessInJob(proc, job, out inJob)) rb.Add("\"inJob\":" + (inJob ? "true" : "false"));
      o.Append(string.Join(",", rb.ToArray()) + "}");

      if (children) o.Append(",\"children\":" + Descendants(pid, job));
      o.Append(",\"ok\":true}");
      return o.ToString();
    } finally {
      // KILL_ON_JOB_CLOSE is never set, so the job outlives this handle: the processes in it keep it, and its limits,
      // alive until the last of them exits.
      CloseHandle(job);
      CloseHandle(proc);
    }
  }

  /** Processes the target started before it joined the job: found, already in the job, assigned now, failed. */
  static string Descendants(uint root, IntPtr job) {
    var parent = new Dictionary<uint, uint>();
    IntPtr snap = CreateToolhelp32Snapshot(0x2, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return "{\"error\":" + Err() + "}";
    try {
      var e = new PE32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE32));
      if (Process32FirstW(snap, ref e)) {
        do { parent[e.th32ProcessID] = e.th32ParentProcessID; } while (Process32NextW(snap, ref e));
      }
    } finally { CloseHandle(snap); }
    var tree = new HashSet<uint>(); tree.Add(root);
    bool grew = true;
    while (grew) {
      grew = false;
      foreach (var kv in parent) {
        if (!tree.Contains(kv.Key) && tree.Contains(kv.Value) && kv.Key != kv.Value) { tree.Add(kv.Key); grew = true; }
      }
    }
    tree.Remove(root);
    int found = 0, inJob = 0, assigned = 0;
    var failed = new List<string>();
    foreach (uint pid in tree) {
      found++;
      IntPtr p = OpenProcess(PROC_ACCESS, false, pid);
      if (p == IntPtr.Zero) { failed.Add("{\"pid\":" + pid + ",\"stage\":\"open-process\",\"error\":" + Err() + "}"); continue; }
      try {
        bool member;
        if (IsProcessInJob(p, job, out member) && member) { inJob++; continue; }
        if (AssignProcessToJobObject(job, p)) assigned++;
        else failed.Add("{\"pid\":" + pid + ",\"stage\":\"assign\",\"error\":" + Err() + "}");
      } finally { CloseHandle(p); }
    }
    return "{\"found\":" + found + ",\"inJob\":" + inJob + ",\"assigned\":" + assigned + ",\"failed\":[" +
      string.Join(",", failed.ToArray()) + "]}";
  }

}
`;

/** Line that ends the C# source on the helper's stdin. */
export const SOURCE_END = '//devicelab-end-of-source';

/**
 * The PowerShell bootstrap, small enough for `-EncodedCommand`: read the C# source from stdin up to
 * {@link SOURCE_END}, compile it, print `ready`, then read one request line and print the JSON answer. Compiling first
 * lets a caller start the helper before the browser and send the PID the moment it exists.
 */
export const HELPER_BOOTSTRAP = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  'try {',
  '  $sb = New-Object System.Text.StringBuilder',
  '  while ($true) {',
  '    $l = [Console]::In.ReadLine()',
  `    if ($null -eq $l -or $l -eq '${SOURCE_END}') { break }`,
  '    [void]$sb.AppendLine($l)',
  '  }',
  '  Add-Type -TypeDefinition $sb.ToString()',
  "  [Console]::Out.WriteLine('ready')",
  '  [Console]::Out.Flush()',
  '  $line = [Console]::In.ReadLine()',
  '  [Console]::Out.WriteLine([DevicelabJob]::Run($line))',
  '} catch {',
  `  $m = ($_.Exception.Message -replace '[\\r\\n"\\\\]', ' ')`,
  `  [Console]::Out.WriteLine('{"ok":false,"stage":"helper","error":0,"message":"' + $m + '"}')`,
  '}',
].join('\n');

/** The C# helper source followed by the end line, as written to the helper's stdin. */
export const HELPER_SOURCE = `${CSHARP}\n${SOURCE_END}\n`;

/** `-EncodedCommand` payload (UTF-16LE base64): not subject to the execution policy, nothing written to disk. */
export function encodedHelperCommand(script = HELPER_BOOTSTRAP): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}
