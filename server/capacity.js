import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const GiB = 2 ** 30;

// The models run remotely. Allow a small GPU bonus for local rendering and
// previews, but always budget for the processes, browsers and builds in RAM.
export function estimate({ ram, threads, vram, free }, running = 0) {
  const bonus = vram >= 11.5 ? 2 : vram >= 5.5 ? 1 : 0;
  const ceiling = Math.max(1, Math.min(24, Math.floor(threads / 2),
    Math.floor((ram - 4) / 2), Math.floor(ram / 4) + bonus));
  // Free memory already excludes the working set of existing agents.
  const limit = Math.max(1, Math.min(ceiling, running + Math.floor((free - 2) / 2)));
  return { ceiling, limit };
}

export async function graphics() {
  const options = { windowsHide: true, timeout: 3000, maxBuffer: 65536 };
  try {
    if (process.platform === 'win32') {
      // Read the 64-bit value. AdapterRAM can truncate cards above 4 GiB.
      const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const cmd = "Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | ForEach-Object { if ($_.DriverDesc) { Write-Output ($_.DriverDesc + ', ' + [int64]($_.'HardwareInformation.qwMemorySize' / 1MB)) } }";
      const { stdout } = await run(shell, ['-NoProfile', '-NonInteractive', '-Command', cmd], options);
      const gpu = parseGpu(stdout);
      if (gpu) return gpu;
    }
  } catch {}
  try {
    const file = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'nvidia-smi.exe') : 'nvidia-smi';
    const { stdout } = await run(file, ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], options);
    return parseGpu(stdout);
  } catch { return null; }
}

export function parseGpu(output) {
  let best = null;
  for (const line of output.split(/\r?\n/)) {
    const match = line.trim().match(/^(.+),\s*(\d+)$/);
    if (!match) continue;
    const vram = Number(match[2]) / 1024;
    if (vram > (best?.vram || 0) && vram <= 1024) best = { gpu: match[1], vram };
  }
  return best;
}

export function measure(gpu, running) {
  const sample = { ram: os.totalmem() / GiB, free: os.freemem() / GiB, threads: os.availableParallelism(), vram: 0, ...gpu };
  return { ...sample, ...estimate(sample, running) };
}
