/**
 * The Win32 side of the Windows job executor (windows-job.ts): a C# P/Invoke helper compiled by Windows PowerShell's
 * `Add-Type` at run time, so no native addon, no npm dependency and no install is needed. Once compiled it prints
 * `ready`, then answers request lines from stdin, one JSON line each, until stdin ends. It keeps the job handle open
 * meanwhile (so `check` can test membership) and closes it when stdin ends; `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` is
 * never set, so the job and its limits stay with the process tree.
 *
 * Requests: space-separated `key=value` tokens after the action.
 * - `apply pid=1234 affinity=0xff jobmem=8589934592 cpurate=2500 children=1`: a job for a running process (by PID).
 * - `launch affinity=0xff ... stdio=pipe exe=<b64> cmd=<b64> cwd=<b64> env=<b64>`: starts the process inside the job.
 *   `CreateProcessW` with `CREATE_SUSPENDED` and a `STARTUPINFOEX` whose attribute list carries
 *   `PROC_THREAD_ATTRIBUTE_JOB_LIST` (Windows 10 1607 and later; on older systems the suspended process is assigned
 *   with `AssignProcessToJobObject`) and `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`, then `ResumeThread`: the process is in
 *   the job before its first instruction, so every child it starts inherits the job. Its stdio comes from the
 *   helper's own inherited CRT descriptors (`lpReserved2`, the format libuv and the C runtime use): fd 5 becomes the
 *   process's stderr, fds 3 and 4 its fds 3 and 4 with `stdio=pipe` (Chromium's `--remote-debugging-pipe`); stdin and
 *   stdout are `NUL`. The handle list keeps the helper's own stdin and stdout out of the process. Base64 values are UTF-8; `env` is the `K=V` entries joined
 *   with NUL.
 * - `check`: every process of the tree (the root and its descendants by parent PID, created after their parent)
 *   tested with `IsProcessInJob`. The helper also scans the tree every 250 ms from the moment the job is applied and
 *   remembers every process it found outside, so `check` reports one that escaped and exited since.
 * - `kill`: `TerminateJobObject` (the whole tree of a launched process).
 * After a successful `apply` or `launch` a waiter thread prints `{"event":"exit","code":N}` when the process exits
 * and ends the helper.
 */

/** C# 5 (Windows PowerShell 5.1 compiles with the .NET Framework compiler): no interpolation, no `out var`. */
const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;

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
  // String fields as IntPtr: GetStartupInfoW returns pointers into the process parameters, never to be freed.
  [StructLayout(LayoutKind.Sequential)]
  struct STARTUPINFO {
    public int cb; public IntPtr lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public uint dwProcessId, dwThreadId; }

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
  static extern bool TerminateJobObject(IntPtr job, uint code);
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
  [DllImport("kernel32.dll")]
  static extern void GetStartupInfoW(out STARTUPINFO si);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);
  [DllImport("kernel32.dll")]
  static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
    IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateProcess(IntPtr proc, uint code);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr proc, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetProcessTimes(IntPtr proc, out long creation, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);

  const int EXTENDED = 9, CPU_RATE = 15;
  const uint AFFINITY = 0x10, PROCESS_MEMORY = 0x100, JOB_MEMORY = 0x200;
  const uint RATE_ENABLE = 0x1, RATE_HARD_CAP = 0x4;
  // PROCESS_TERMINATE | PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION: what AssignProcessToJobObject needs.
  const uint PROC_ACCESS = 0x0001 | 0x0100 | 0x1000;
  const uint SYNCHRONIZE = 0x00100000;
  const uint QUERY_LIMITED = 0x1000;
  const uint CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400, EXTENDED_STARTUPINFO_PRESENT = 0x80000;
  const int ATTR_HANDLE_LIST = 0x20002, ATTR_JOB_LIST = 0x2000D;
  const byte FOPEN = 0x01, FPIPE = 0x08, FDEV = 0x40;

  static readonly object Gate = new object();
  static IntPtr Job = IntPtr.Zero, Proc = IntPtr.Zero;
  static uint Root = 0;
  static IntPtr Watch = IntPtr.Zero;
  static readonly object ScanGate = new object();
  static readonly HashSet<string> Seen = new HashSet<string>();
  static readonly List<string> Outside = new List<string>();
  static int Checked = 0;

  static Dictionary<string, string> Parse(string[] tokens) {
    var d = new Dictionary<string, string>();
    for (int i = 1; i < tokens.Length; i++) {
      int eq = tokens[i].IndexOf('=');
      if (eq > 0) d[tokens[i].Substring(0, eq)] = tokens[i].Substring(eq + 1);
    }
    return d;
  }
  static string Get(Dictionary<string, string> d, string k) { string v; return d.TryGetValue(k, out v) ? v : null; }
  static string B64(Dictionary<string, string> d, string k) {
    string v = Get(d, k);
    return v == null ? null : Encoding.UTF8.GetString(Convert.FromBase64String(v));
  }
  static string Hex(ulong v) { return "\"0x" + v.ToString("x") + "\""; }
  static string Str(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s ?? "") {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < ' ') b.Append(' ');
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }
  static int Err() { return Marshal.GetLastWin32Error(); }

  static void Write(string line) {
    lock (Gate) { Console.Out.WriteLine(line); Console.Out.Flush(); }
  }

  /** Answers request lines until stdin ends, then closes the job handle (the job stays with its processes). */
  public static void Serve() {
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string answer;
      try { answer = Run(line); }
      catch (Exception e) { answer = "{\"ok\":false,\"stage\":\"helper\",\"error\":0,\"message\":" + Str(e.Message) + "}"; }
      Write(answer);
      if (Watch != IntPtr.Zero) { StartWatch(Watch); StartMonitor(); Watch = IntPtr.Zero; }
    }
    lock (ScanGate) lock (Gate) {
      if (Job != IntPtr.Zero) CloseHandle(Job);
      if (Proc != IntPtr.Zero) CloseHandle(Proc);
      Job = IntPtr.Zero; Proc = IntPtr.Zero;
    }
  }

  /**
   * After the answer is written: waits for the process, prints its exit code and ends the helper (closing its handles),
   * so no helper outlives the process it serves.
   */
  static void StartWatch(IntPtr proc) {
    var waiter = new Thread(delegate () {
      WaitForSingleObject(proc, 0xFFFFFFFF);
      uint code;
      string c = GetExitCodeProcess(proc, out code) ? code.ToString(CultureInfo.InvariantCulture) : "null";
      Write("{\"event\":\"exit\",\"code\":" + c + "}");
      Environment.Exit(0);
    });
    waiter.IsBackground = true;
    waiter.Start();
  }

  public static string Run(string line) {
    if (line == null) return "{\"ok\":false,\"stage\":\"input\",\"error\":0}";
    string[] tokens = line.Trim().Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
    if (tokens.Length == 0) return "{\"ok\":false,\"stage\":\"input\",\"error\":0}";
    var a = Parse(tokens);
    if (tokens[0] == "check") return Check();
    if (tokens[0] == "kill") return Kill();
    if (Job != IntPtr.Zero) return "{\"ok\":false,\"stage\":\"input\",\"error\":0,\"message\":\"a job is already applied\"}";
    if (tokens[0] == "apply") return Apply(a);
    if (tokens[0] == "launch") return Launch(a);
    return "{\"ok\":false,\"stage\":\"input\",\"error\":0}";
  }

  static bool Elevated() {
    try { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); }
    catch { return false; }
  }

  /** Sets the requested limits one at a time (cumulative flags), so a failure is attributed to its limit. */
  static string SetLimits(IntPtr job, Dictionary<string, string> a) {
    string aff = Get(a, "affinity"), jobmem = Get(a, "jobmem"), procmem = Get(a, "procmem"), cpurate = Get(a, "cpurate");
    var ext = new EXT();
    uint flags = 0;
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
    return ",\"set\":{" + string.Join(",", parts.ToArray()) + "}";
  }

  /** The job's limits, the process's effective affinity and its membership. */
  static string Readback(IntPtr job, IntPtr proc) {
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
    return ",\"readback\":{" + string.Join(",", rb.ToArray()) + "}";
  }

  static string Apply(Dictionary<string, string> a) {
    var o = new StringBuilder();
    uint pid = uint.Parse(Get(a, "pid"), CultureInfo.InvariantCulture);
    bool children = Get(a, "children") == "1";
    o.Append("{\"pid\":" + pid + ",\"elevated\":" + (Elevated() ? "true" : "false") + ",\"via\":\"pid\"");

    IntPtr proc = OpenProcess(PROC_ACCESS | SYNCHRONIZE, false, pid);
    if (proc == IntPtr.Zero) { o.Append(",\"ok\":false,\"stage\":\"open-process\",\"error\":" + Err() + "}"); return o.ToString(); }
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) {
      o.Append(",\"ok\":false,\"stage\":\"create-job\",\"error\":" + Err() + "}"); CloseHandle(proc); return o.ToString();
    }
    o.Append(SetLimits(job, a));
    bool assigned = AssignProcessToJobObject(job, proc);
    o.Append(",\"assign\":" + (assigned ? 0 : Err()));
    if (!assigned) {
      o.Append(",\"ok\":false,\"stage\":\"assign\"}"); CloseHandle(job); CloseHandle(proc); return o.ToString();
    }
    o.Append(Readback(job, proc));
    if (children) o.Append(",\"children\":" + Descendants(pid, job));
    // The handles stay open until stdin ends or the process exits, for check; KILL_ON_JOB_CLOSE is never set.
    lock (Gate) { Job = job; Proc = proc; Root = pid; }
    Watch = proc;
    o.Append(",\"ok\":true}");
    return o.ToString();
  }

  /** The helper's own CRT descriptors (lpReserved2, the format libuv writes): fd -> handle, -1 when not open. */
  static IntPtr[] InheritedFds() {
    STARTUPINFO si;
    GetStartupInfoW(out si);
    int size = si.cbReserved2 & 0xffff;
    if (size < 4 || si.lpReserved2 == IntPtr.Zero) return new IntPtr[0];
    int count = Marshal.ReadInt32(si.lpReserved2);
    int max = (size - 4) / (1 + IntPtr.Size);
    if (count > max) count = max;
    if (count < 0) count = 0;
    var h = new IntPtr[count];
    for (int i = 0; i < count; i++) {
      byte flag = Marshal.ReadByte(si.lpReserved2, 4 + i);
      IntPtr v = Marshal.ReadIntPtr(si.lpReserved2, 4 + count + i * IntPtr.Size);
      h[i] = (flag & FOPEN) != 0 ? v : new IntPtr(-1);
    }
    return h;
  }

  static bool Valid(IntPtr h) { return h != IntPtr.Zero && h != new IntPtr(-1); }

  static string Launch(Dictionary<string, string> a) {
    var o = new StringBuilder();
    o.Append("{\"elevated\":" + (Elevated() ? "true" : "false"));
    string exe = B64(a, "exe"), cmd = B64(a, "cmd"), cwd = B64(a, "cwd"), env = B64(a, "env");
    bool pipe = Get(a, "stdio") == "pipe";
    if (exe == null || cmd == null) { o.Append(",\"ok\":false,\"stage\":\"input\",\"error\":0}"); return o.ToString(); }

    IntPtr[] fds = InheritedFds();
    IntPtr err = fds.Length > 5 ? fds[5] : new IntPtr(-1);
    if (!Valid(err) || (pipe && (fds.Length < 5 || !Valid(fds[3]) || !Valid(fds[4])))) {
      o.Append(",\"ok\":false,\"stage\":\"stdio\",\"error\":0,\"message\":\"the helper has no stdio to pass (fds 3, 4, 5)\"}");
      return o.ToString();
    }
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) { o.Append(",\"ok\":false,\"stage\":\"create-job\",\"error\":" + Err() + "}"); return o.ToString(); }
    o.Append(SetLimits(job, a));

    // GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, OPEN_EXISTING.
    IntPtr nul = CreateFileW("NUL", 0x80000000 | 0x40000000, 0x1 | 0x2, IntPtr.Zero, 3, 0, IntPtr.Zero);
    var inherit = new List<IntPtr>();
    inherit.Add(nul); inherit.Add(err);
    if (pipe) { inherit.Add(fds[3]); inherit.Add(fds[4]); }
    foreach (IntPtr h in inherit) SetHandleInformation(h, 1, 1);

    byte[] flags = pipe
      ? new byte[] { FOPEN | FDEV, FOPEN | FDEV, FOPEN | FPIPE, FOPEN | FPIPE, FOPEN | FPIPE }
      : new byte[] { FOPEN | FDEV, FOPEN | FDEV, FOPEN | FPIPE };
    IntPtr[] std = pipe ? new IntPtr[] { nul, nul, err, fds[3], fds[4] } : new IntPtr[] { nul, nul, err };
    int n = flags.Length;
    int reservedSize = 4 + n + n * IntPtr.Size;
    IntPtr reserved = Marshal.AllocHGlobal(reservedSize);
    IntPtr handles = Marshal.AllocHGlobal(IntPtr.Size * inherit.Count);
    IntPtr jobs = Marshal.AllocHGlobal(IntPtr.Size);
    IntPtr envBlock = env == null ? IntPtr.Zero : Marshal.StringToHGlobalUni(env + "\0");
    Marshal.WriteInt32(reserved, n);
    for (int i = 0; i < n; i++) Marshal.WriteByte(reserved, 4 + i, flags[i]);
    for (int i = 0; i < n; i++) Marshal.WriteIntPtr(reserved, 4 + n + i * IntPtr.Size, std[i]);
    for (int i = 0; i < inherit.Count; i++) Marshal.WriteIntPtr(handles, i * IntPtr.Size, inherit[i]);
    Marshal.WriteIntPtr(jobs, job);

    string via = "job-list";
    PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
    bool created = false;
    int createError = 0;
    try {
      for (int attempt = 0; attempt < 2 && !created; attempt++) {
        bool jobList = attempt == 0;
        IntPtr size = IntPtr.Zero;
        int count = jobList ? 2 : 1;
        InitializeProcThreadAttributeList(IntPtr.Zero, count, 0, ref size);
        IntPtr list = Marshal.AllocHGlobal(size);
        try {
          if (!InitializeProcThreadAttributeList(list, count, 0, ref size)) { createError = Err(); Marshal.FreeHGlobal(list); list = IntPtr.Zero; continue; }
          bool ok = UpdateProcThreadAttribute(list, 0, new IntPtr(ATTR_HANDLE_LIST), handles,
            new IntPtr(IntPtr.Size * inherit.Count), IntPtr.Zero, IntPtr.Zero);
          if (ok && jobList)
            ok = UpdateProcThreadAttribute(list, 0, new IntPtr(ATTR_JOB_LIST), jobs, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero);
          if (!ok) { createError = Err(); continue; }
          var si = new STARTUPINFOEX();
          si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
          si.StartupInfo.dwFlags = 0x100; // STARTF_USESTDHANDLES
          si.StartupInfo.hStdInput = nul; si.StartupInfo.hStdOutput = nul; si.StartupInfo.hStdError = err;
          si.StartupInfo.cbReserved2 = (short)reservedSize; si.StartupInfo.lpReserved2 = reserved;
          si.lpAttributeList = list;
          created = CreateProcessW(exe, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, true,
            CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT, envBlock, cwd, ref si, out pi);
          if (!created) createError = Err();
          else via = jobList ? "job-list" : "suspended-assign";
        } finally {
          if (list != IntPtr.Zero) { DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); }
        }
      }
    } finally {
      Marshal.FreeHGlobal(reserved); Marshal.FreeHGlobal(handles); Marshal.FreeHGlobal(jobs);
      if (envBlock != IntPtr.Zero) Marshal.FreeHGlobal(envBlock);
      // The process has its own copies now; the helper keeps none, so the streams end with the process.
      foreach (IntPtr h in inherit) CloseHandle(h);
    }
    if (!created) {
      CloseHandle(job);
      o.Append(",\"ok\":false,\"stage\":\"create-process\",\"error\":" + createError + "}");
      return o.ToString();
    }
    o.Append(",\"pid\":" + pi.dwProcessId + ",\"via\":\"" + via + "\"");
    if (via == "suspended-assign") {
      bool assigned = AssignProcessToJobObject(job, pi.hProcess);
      o.Append(",\"assign\":" + (assigned ? 0 : Err()));
      if (!assigned) {
        TerminateProcess(pi.hProcess, 1);
        CloseHandle(pi.hThread); CloseHandle(pi.hProcess); CloseHandle(job);
        o.Append(",\"ok\":false,\"stage\":\"assign\"}");
        return o.ToString();
      }
    } else o.Append(",\"assign\":0");
    o.Append(Readback(job, pi.hProcess));
    lock (Gate) { Job = job; Proc = pi.hProcess; Root = pi.dwProcessId; }
    Watch = pi.hProcess;
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);
    o.Append(",\"ok\":true}");
    return o.ToString();
  }

  static string Kill() {
    if (Job == IntPtr.Zero) return "{\"ok\":false,\"stage\":\"kill\",\"error\":0}";
    bool ok = TerminateJobObject(Job, 1);
    return "{\"ok\":" + (ok ? "true" : "false") + ",\"kill\":" + (ok ? 0 : Err()) + "}";
  }

  /** Parent PIDs and executable names from one process snapshot. */
  static bool Snapshot(Dictionary<uint, uint> parent, Dictionary<uint, string> names) {
    IntPtr snap = CreateToolhelp32Snapshot(0x2, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return false;
    try {
      var e = new PE32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE32));
      if (Process32FirstW(snap, ref e)) {
        do { parent[e.th32ProcessID] = e.th32ParentProcessID; names[e.th32ProcessID] = e.szExeFile; }
        while (Process32NextW(snap, ref e));
      }
    } finally { CloseHandle(snap); }
    return true;
  }

  /** Creation time (FILETIME ticks), or -1 when the process cannot be opened. */
  static long CreatedAt(uint pid, Dictionary<uint, long> cache) {
    long t;
    if (cache.TryGetValue(pid, out t)) return t;
    t = -1;
    IntPtr p = OpenProcess(QUERY_LIMITED, false, pid);
    if (p != IntPtr.Zero) {
      long c, e, k, u;
      if (GetProcessTimes(p, out c, out e, out k, out u)) t = c;
      CloseHandle(p);
    }
    cache[pid] = t;
    return t;
  }

  /**
   * The root and its descendants by parent PID. A parent PID can outlive its process and be reused, so a process
   * counts as a child only if it was created after the parent (one whose creation time cannot be read is left out:
   * it cannot be told apart from an unrelated process).
   */
  static HashSet<uint> Tree(uint root, Dictionary<uint, uint> parent, Dictionary<uint, long> created) {
    var tree = new HashSet<uint>(); tree.Add(root);
    var rejected = new HashSet<uint>();
    bool grew = true;
    while (grew) {
      grew = false;
      foreach (var kv in parent) {
        if (tree.Contains(kv.Key) || rejected.Contains(kv.Key) || !tree.Contains(kv.Value) || kv.Key == kv.Value) continue;
        long child = CreatedAt(kv.Key, created), parentAt = CreatedAt(kv.Value, created);
        if (child < 0 || (parentAt >= 0 && child < parentAt)) { rejected.Add(kv.Key); continue; }
        tree.Add(kv.Key); grew = true;
      }
    }
    return tree;
  }

  static string NameOf(Dictionary<uint, string> names, uint pid) { string s; return names.TryGetValue(pid, out s) ? s : ""; }

  /** Processes the target started before it joined the job: found, already in the job, assigned now, failed. */
  static string Descendants(uint root, IntPtr job) {
    var parent = new Dictionary<uint, uint>();
    var names = new Dictionary<uint, string>();
    if (!Snapshot(parent, names)) return "{\"error\":" + Err() + "}";
    var tree = Tree(root, parent, new Dictionary<uint, long>());
    tree.Remove(root);
    int found = 0, inJob = 0, assigned = 0;
    var failed = new List<string>();
    foreach (uint pid in tree) {
      found++;
      IntPtr p = OpenProcess(PROC_ACCESS, false, pid);
      string who = "{\"pid\":" + pid + ",\"name\":" + Str(NameOf(names, pid));
      if (p == IntPtr.Zero) { failed.Add(who + ",\"stage\":\"open-process\",\"error\":" + Err() + "}"); continue; }
      try {
        bool member;
        if (IsProcessInJob(p, job, out member) && member) { inJob++; continue; }
        if (AssignProcessToJobObject(job, p)) assigned++;
        else failed.Add(who + ",\"stage\":\"assign\",\"error\":" + Err() + "}");
      } finally { CloseHandle(p); }
    }
    return "{\"found\":" + found + ",\"inJob\":" + inJob + ",\"assigned\":" + assigned + ",\"failed\":[" +
      string.Join(",", failed.ToArray()) + "]}";
  }

  /**
   * One scan of the tree: each process not seen before (PID and creation time) is tested with IsProcessInJob; one
   * outside the job (with its affinity) or not checkable (with the Win32 error) is remembered for the session, so a
   * short-lived process that escaped is still reported after it exited.
   */
  static void Scan() {
    lock (ScanGate) {
      IntPtr job; uint root;
      lock (Gate) { job = Job; root = Root; }
      if (job == IntPtr.Zero) return;
      var parent = new Dictionary<uint, uint>();
      var names = new Dictionary<uint, string>();
      if (!Snapshot(parent, names)) return;
      var created = new Dictionary<uint, long>();
      var tree = Tree(root, parent, created);
      if (!parent.ContainsKey(root)) tree.Remove(root);
      foreach (uint pid in tree) {
        string key = pid + ":" + CreatedAt(pid, created);
        if (Seen.Contains(key)) continue;
        string who = "{\"pid\":" + pid + ",\"name\":" + Str(NameOf(names, pid));
        IntPtr p = OpenProcess(QUERY_LIMITED, false, pid);
        if (p == IntPtr.Zero) {
          int e = Err();
          if (e != 87) { Seen.Add(key); Outside.Add(who + ",\"error\":" + e + "}"); } // 87: it exited meanwhile
          continue;
        }
        try {
          bool member;
          if (!IsProcessInJob(p, job, out member)) { Seen.Add(key); Outside.Add(who + ",\"error\":" + Err() + "}"); continue; }
          Seen.Add(key);
          Checked++;
          if (member) continue;
          UIntPtr pm, sm;
          Outside.Add(who + (GetProcessAffinityMask(p, out pm, out sm) ? ",\"affinity\":" + Hex(pm.ToUInt64()) : "") + "}");
        } finally { CloseHandle(p); }
      }
    }
  }

  /** Scans the tree every 250 ms until the helper ends. */
  static void StartMonitor() {
    var monitor = new Thread(delegate () {
      while (true) {
        Thread.Sleep(250);
        try { Scan(); } catch { }
      }
    });
    monitor.IsBackground = true;
    monitor.Start();
  }

  /** Every process of the tree seen so far (a fresh scan included): how many were checked, and the ones outside. */
  static string Check() {
    uint root;
    lock (Gate) { if (Job == IntPtr.Zero) return "{\"ok\":false,\"stage\":\"check\",\"error\":0,\"message\":\"no job\"}"; root = Root; }
    Scan();
    lock (ScanGate) {
      return "{\"ok\":true,\"check\":{\"root\":" + root + ",\"processes\":" + Checked + ",\"outside\":[" +
        string.Join(",", Outside.ToArray()) + "]}}";
    }
  }
}
`;

/** Line that ends the C# source on the helper's stdin. */
export const SOURCE_END = '//devicelab-end-of-source';

/**
 * The PowerShell bootstrap, small enough for `-EncodedCommand`: read the C# source from stdin up to
 * {@link SOURCE_END}, compile it, print `ready`, then answer request lines until stdin ends. Compiling first lets a
 * caller start the helper before the browser and send the request the moment it is needed.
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
  '  [DevicelabJob]::Serve()',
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
