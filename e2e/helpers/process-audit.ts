import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProcessSnapshotEntry {
  pid: number;
  parentPid: number | null;
  name: string;
  commandLine: string | null;
}

const ALWAYS_TRACKED_IMAGES = new Set([
  "ffmpeg.exe",
  "ffprobe.exe",
  "whisper-cli.exe",
  "ffmpeg",
  "ffprobe",
  "whisper-cli",
]);

const PYTHON_IMAGES = new Set([
  "python.exe",
  "python3.exe",
  "python",
  "python3",
]);

function isTrackedMediaProcess(entry: ProcessSnapshotEntry): boolean {
  const lowerName = entry.name.toLowerCase();
  if (ALWAYS_TRACKED_IMAGES.has(lowerName)) {
    return true;
  }
  if (PYTHON_IMAGES.has(lowerName)) {
    const cmd = (entry.commandLine ?? "").toLowerCase();
    return cmd.includes("antigravity_bridge") || cmd.includes("clipforge");
  }
  return false;
}

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

async function snapshotWindowsViaCim(): Promise<ProcessSnapshotEntry[]> {
  const script = [
    "$procs = Get-CimInstance Win32_Process -Filter \"",
    "Name = 'ffmpeg.exe' OR Name = 'ffprobe.exe' OR Name = 'whisper-cli.exe' OR Name = 'python.exe' OR Name = 'python3.exe'",
    '" | Select-Object ProcessId, ParentProcessId, Name, CommandLine;',
    "if ($null -eq $procs) { '[]' } else { $procs | ConvertTo-Json -Compress }",
  ].join("");

  const { stdout } = await execFileAsync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 10_000 }
  );

  const trimmed = stdout.trim();
  if (!trimmed) {
    return [];
  }

  interface CimProc {
    ProcessId?: number;
    ParentProcessId?: number | null;
    Name?: string;
    CommandLine?: string | null;
  }

  const parsed = JSON.parse(trimmed) as CimProc | CimProc[];
  const list = Array.isArray(parsed) ? parsed : [parsed];

  return list
    .filter((item): item is CimProc & { ProcessId: number; Name: string } =>
      typeof item.ProcessId === "number" && typeof item.Name === "string"
    )
    .map((item) => ({
      pid: item.ProcessId,
      parentPid:
        typeof item.ParentProcessId === "number" ? item.ParentProcessId : null,
      name: item.Name,
      commandLine: item.CommandLine ?? null,
    }))
    .filter(isTrackedMediaProcess);
}

async function snapshotWindowsViaTasklist(): Promise<ProcessSnapshotEntry[]> {
  const { stdout } = await execFileAsync(
    "tasklist",
    ["/FO", "CSV", "/NH"],
    { windowsHide: true, timeout: 10_000 }
  );

  const entries: ProcessSnapshotEntry[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = parseCsvRow(line);
    if (cols.length < 2) continue;
    const name = cols[0] ?? "";
    const pid = Number.parseInt(cols[1] ?? "", 10);
    if (!Number.isFinite(pid)) continue;
    if (ALWAYS_TRACKED_IMAGES.has(name.toLowerCase())) {
      entries.push({
        pid,
        parentPid: null,
        name,
        commandLine: null,
      });
    }
  }
  return entries;
}

async function snapshotPosixViaPs(): Promise<ProcessSnapshotEntry[]> {
  const { stdout } = await execFileAsync(
    "ps",
    ["-eo", "pid=,ppid=,comm=,args="],
    { timeout: 10_000 }
  );

  const entries: ProcessSnapshotEntry[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1], 10);
    const parentPid = Number.parseInt(match[2], 10);
    const name = match[3] ?? "";
    const commandLine = match[4] ?? "";
    const entry: ProcessSnapshotEntry = {
      pid,
      parentPid: Number.isFinite(parentPid) ? parentPid : null,
      name,
      commandLine,
    };
    if (isTrackedMediaProcess(entry)) {
      entries.push(entry);
    }
  }
  return entries;
}

export async function snapshotMediaProcesses(): Promise<ProcessSnapshotEntry[]> {
  if (process.platform === "win32") {
    try {
      return await snapshotWindowsViaCim();
    } catch {
      return await snapshotWindowsViaTasklist();
    }
  }
  return snapshotPosixViaPs();
}

export async function snapshotProcessIds(): Promise<Set<number>> {
  const entries = await snapshotMediaProcesses();
  return new Set(entries.map((entry) => entry.pid));
}

export interface AssertNoOrphanOptions {
  settleMs?: number;
  timeoutMs?: number;
  matchCommandSubstring?: string;
}

export async function assertNoOrphanProcesses(
  baseline: Set<number> | ProcessSnapshotEntry[],
  opts: AssertNoOrphanOptions = {}
): Promise<void> {
  const settleMs = opts.settleMs ?? 400;
  const timeoutMs = opts.timeoutMs ?? 3000;
  const matchSub = opts.matchCommandSubstring?.toLowerCase();

  const baselinePids =
    baseline instanceof Set
      ? baseline
      : new Set(baseline.map((entry) => entry.pid));

  if (settleMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }

  const deadline = Date.now() + timeoutMs;
  let remaining: ProcessSnapshotEntry[] = [];

  while (true) {
    const current = await snapshotMediaProcesses();
    remaining = current.filter((proc) => {
      if (baselinePids.has(proc.pid)) {
        return false;
      }
      if (matchSub) {
        return (proc.commandLine ?? "").toLowerCase().includes(matchSub);
      }
      return true;
    });

    if (remaining.length === 0 || Date.now() >= deadline) {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  if (remaining.length > 0) {
    const formatted = remaining
      .map(
        (p) =>
          `PID=${p.pid} PPID=${p.parentPid ?? "?"} Name=${p.name} Cmd=${p.commandLine ?? "<unknown>"}`
      )
      .join("\n  ");
    throw new Error(
      `Detected ${remaining.length} orphan media/bridge process(es) still running:\n  ${formatted}`
    );
  }
}
