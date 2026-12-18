import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Answer = { result: string; reason?: string; commit?: string; by?: number };
export type ShipRequest = { n: number; sent: number; done: boolean; answer?: Answer };

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
};

export const shipRequests = (dir: string): ShipRequest[] => {
  const outbox = join(dir, 'out');
  if (!existsSync(outbox)) return [];
  return readdirSync(outbox).map((name) => /^(\d+)\.json$/.exec(name)?.[1]).filter((n) => n !== undefined).map(Number)
    .sort((a, b) => b - a).map((n) => {
      const body = readJson(join(outbox, `${n}.json`));
      const answer = readJson(join(dir, 'in', `${n}.json`));
      return {
        n,
        sent: statSync(join(outbox, `${n}.json`)).mtimeMs,
        done: typeof body === 'object' && body !== null && 'done' in body && body.done === true,
        ...(typeof answer === 'object' && answer !== null && 'result' in answer ? { answer: answer as Answer } : {}),
      };
    });
};

const outputTailBytes = 64 * 1024;

// The page shows only the tail, so a long check log stays small; undefined before ship starts the request.
export const requestOutput = (dir: string, n: number): string | undefined => {
  const log = join(dir, 'in', `${n}.log`);
  if (!existsSync(log)) return undefined;
  const size = statSync(log).size;
  const length = Math.min(size, outputTailBytes);
  const buffer = Buffer.alloc(length);
  const fd = openSync(log, 'r');
  try {
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return buffer.toString('utf8');
};

export const writeAnswer = (inbox: string, n: number, body: Record<string, unknown>) => {
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, `${n}.json.tmp`), `${JSON.stringify(body)}\n`);
  renameSync(join(inbox, `${n}.json.tmp`), join(inbox, `${n}.json`));
};
