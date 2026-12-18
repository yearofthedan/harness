import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import type { Run } from '../ports/process.ts';
import { text } from '../shell.ts';

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const spawnDetached = (command: string, args: string[], log: string, name: string): number => {
  const out = openSync(log, 'a');
  const child = spawn(command, args, { detached: true, stdio: ['ignore', out, out] });
  closeSync(out);
  child.unref();
  if (child.pid === undefined) throw new Error(`${name} did not start`);
  return child.pid;
};

export const commandLineHas = (run: Run, pid: number, fragment: string): boolean => {
  try {
    return text(run('ps', ['-p', String(pid), '-o', 'command='], { quiet: true })).includes(fragment);
  } catch {
    return false;
  }
};

export const terminate = async (pid: number, { pollMs, limitMs = Infinity }: { pollMs: number; limitMs?: number }): Promise<boolean> => {
  process.kill(pid, 'SIGTERM');
  for (let waited = 0; alive(pid) && waited < limitMs; waited += pollMs) await new Promise((resolve) => setTimeout(resolve, pollMs));
  return !alive(pid);
};
