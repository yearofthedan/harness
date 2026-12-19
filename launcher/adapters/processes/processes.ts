import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Read } from '../../ports/process.ts';

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const spawnDetached = (command: string, args: string[], log: string, name: string): number => {
  mkdirSync(dirname(log), { recursive: true });
  const out = openSync(log, 'a');
  const child = spawn(command, args, { detached: true, stdio: ['ignore', out, out] });
  closeSync(out);
  child.unref();
  if (child.pid === undefined) throw new Error(`${name} did not start`);
  return child.pid;
};

export const commandLineHas = (read: Read, pid: number, fragment: string): boolean => {
  try {
    return read('ps', ['-p', String(pid), '-o', 'command='], { quiet: true }).includes(fragment);
  } catch {
    return false;
  }
};

export const terminate = async (pid: number, { pollMs, limitMs = Infinity }: { pollMs: number; limitMs?: number }): Promise<boolean> => {
  process.kill(pid, 'SIGTERM');
  for (let waited = 0; alive(pid) && waited < limitMs; waited += pollMs) await new Promise((resolve) => setTimeout(resolve, pollMs));
  return !alive(pid);
};
