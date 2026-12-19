import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync,
  statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Answer, requestDone, type ShipRequest } from '../../domain/requests.ts';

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
        done: requestDone(body),
        ...(typeof answer === 'object' && answer !== null && 'result' in answer ? { answer: answer as Answer } : {}),
      };
    });
};

const outputTailBytes = 64 * 1024;

const requestLog = (dir: string, n: number) => join(dir, 'in', `${n}.log`);

export const clearRequestLog = (dir: string, n: number): string => {
  const log = requestLog(dir, n);
  rmSync(log, { force: true });
  return log;
};

// The page shows only the tail, so a long check log stays small; undefined before ship starts the request.
export const requestOutput = (dir: string, n: number): string | undefined => {
  const log = requestLog(dir, n);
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

const requestLimit = 4096;

const regular = (path: string) => existsSync(path) && lstatSync(path).isFile();

export const acceptRequest = (dir: string, id: string, n: number, head: string): { done: boolean; bundled: boolean } => {
  const json = join(dir, 'out', `${n}.json`);
  const given = join(dir, 'out', `${n}.bundle`);
  if (!regular(json) || lstatSync(json).size > requestLimit) {
    throw new Error(`${id} request ${n}: ${n}.json must be a regular file of at most ${requestLimit} bytes`);
  }
  const done = requestDone(JSON.parse(readFileSync(json, 'utf8')));
  if (!regular(given)) return { done, bundled: false };
  copyFileSync(given, head);
  return { done, bundled: true };
};
