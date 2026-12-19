import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { autoShipRepos } from './adapters/files/auto-ship.ts';
import { writeAnswer } from './adapters/files/requests.ts';

type Attempt = { done: Promise<number> };

type WatchSetup = {
  home: string;
  ship: (id: string, n: number, log: string) => Attempt;
  fetch: (repo: string) => void;
  notify: (text: string) => void;
  say: (line: string) => void;
  now?: () => number;
};

export const heartbeatSeconds = 10;
const fetchEveryMs = 60_000;
const retryUnansweredAfterMs = 60_000;

type Answer = { result?: string; reason?: string; commit?: string };
type WaitingRequest = { change: string; dir: string; n: number; sentAt: number };

const changesWithRuns = (home: string, repo: string): string[] => {
  const root = join(home, 'runs', repo);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((change) => existsSync(join(root, change, 'run.json')));
};

const unanswered = (dir: string): number[] => {
  const outbox = join(dir, 'out');
  if (!existsSync(outbox)) return [];
  return readdirSync(outbox).map((name) => /^(\d+)\.json$/.exec(name)?.[1]).filter((n) => n !== undefined).map(Number)
    .filter((n) => !existsSync(join(dir, 'in', `${n}.json`))).sort((a, b) => a - b);
};

const carryToNewest = (change: string, dir: string): WaitingRequest | undefined => {
  const requests = unanswered(dir);
  const newest = requests.at(-1);
  if (newest === undefined) return undefined;
  for (const older of requests.slice(0, -1)) writeAnswer(join(dir, 'in'), older, { result: 'carried', by: newest });
  return { change, dir, n: newest, sentAt: statSync(join(dir, 'out', `${newest}.json`)).mtimeMs };
};

const sentFirst = (requests: (WaitingRequest | undefined)[]): WaitingRequest | undefined =>
  requests.filter((request) => request !== undefined).sort((a, b) => a.sentAt - b.sentAt)[0];

const answerOf = (dir: string, n: number): Answer | undefined => {
  const answer = join(dir, 'in', `${n}.json`);
  return existsSync(answer) ? JSON.parse(readFileSync(answer, 'utf8')) : undefined;
};

const answerLine = (id: string, n: number, { result, commit, reason }: Answer) =>
  `${id} request ${n}: ${result}${commit ? ` ${commit.slice(0, 7)}` : ''}${reason ? `: ${reason}` : ''}`;

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

const markWatched = (home: string, repo: string, changes: string[], at: number) => {
  for (const change of changes) {
    const inbox = join(home, 'runs', repo, change, 'in');
    if (existsSync(inbox)) writeFileSync(join(inbox, 'watching'), `${new Date(at).toISOString()}\n`);
  }
};

const fetchMirror = ({ fetch, say }: WatchSetup, repo: string) => {
  try {
    fetch(repo);
  } catch (error) {
    say(`fetching the mirror of ${repo} failed: ${errorText(error)}`);
  }
};

const requestKey = (repo: string, { change, n }: WaitingRequest) => `${repo}/${change}#${n}`;

type Ended = 'answered' | 'unanswered';

const shipAndReport = ({ ship, say, notify }: WatchSetup, repo: string, { change, dir, n }: WaitingRequest): Promise<Ended> => {
  const id = `${repo}/${change}`;
  say(`${id} request ${n}`);
  const log = join(dir, 'in', `${n}.log`);
  rmSync(log, { force: true });
  return ship(id, n, log).done.then(() => {
    const answer = answerOf(dir, n);
    if (answer === undefined) {
      say(`${id} request ${n} ended without an answer; ship's output is in ${log}, and the watcher tries it again in a minute.`);
      return 'unanswered';
    }
    say(answerLine(id, n, answer));
    if (answer.result === 'stuck') notify(`${id} is stuck: ${answer.reason ?? ''}`);
    return 'answered';
  }, (error: unknown): Ended => {
    say(`${id} request ${n}: ${errorText(error)}`);
    return 'unanswered';
  });
};

// A request that ended without an answer waits a minute before its next try, so a ship that keeps failing to start
// doesn't rerun every 10-second pass.
const unansweredRetries = (now: () => number) => {
  const retryAt = new Map<string, number>();
  return {
    due: (key: string) => now() >= (retryAt.get(key) ?? 0),
    ended(key: string, ended: Ended) {
      if (ended === 'answered') retryAt.delete(key);
      else retryAt.set(key, now() + retryUnansweredAfterMs);
    },
  };
};

export const watcher = (setup: WatchSetup) => {
  const { home } = setup;
  const now = setup.now ?? Date.now;
  const busy = new Map<string, Promise<void>>();
  const fetched = new Map<string, number>();
  const retries = unansweredRetries(now);
  const due = (repo: string, request: WaitingRequest | undefined) =>
    request !== undefined && retries.due(requestKey(repo, request)) ? request : undefined;

  const fetchWhenDue = (repo: string) => {
    if (now() - (fetched.get(repo) ?? 0) < fetchEveryMs) return;
    fetched.set(repo, now());
    fetchMirror(setup, repo);
  };

  const pass = () => {
    for (const repo of autoShipRepos(home)) {
      const changes = changesWithRuns(home, repo);
      markWatched(home, repo, changes, now());
      if (busy.has(repo)) continue;
      fetchWhenDue(repo);
      const next = sentFirst(changes.map((change) => due(repo, carryToNewest(change, join(home, 'runs', repo, change)))));
      if (next === undefined) continue;
      busy.set(repo, shipAndReport(setup, repo, next).then((ended) => retries.ended(requestKey(repo, next), ended))
        .finally(() => busy.delete(repo)));
    }
  };

  return {
    pass,
    busy: () => [...busy.keys()],
    async stop() {
      await Promise.all(busy.values());
    },
  };
};
