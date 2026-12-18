import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { autoShipRepos, shipping } from './auto-ship.ts';
import { writeAnswer } from './requests.ts';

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

const answerOf = (dir: string, n: number, log: string): Answer => {
  const answer = join(dir, 'in', `${n}.json`);
  return existsSync(answer)
    ? JSON.parse(readFileSync(answer, 'utf8'))
    : { result: 'failed', reason: `ship ended without an answer; its output is in ${log}` };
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

const shipAndReport = ({ ship, say, notify }: WatchSetup, repo: string, { change, dir, n }: WaitingRequest): Promise<void> => {
  const id = `${repo}/${change}`;
  say(`${id} request ${n}`);
  const log = join(dir, 'in', `${n}.log`);
  rmSync(log, { force: true });
  return ship(id, n, log).done.then(() => {
    const answer = answerOf(dir, n, log);
    say(answerLine(id, n, answer));
    if (answer.result === 'stuck') notify(`${id} is stuck: ${answer.reason ?? ''}`);
  }, (error: unknown) => {
    say(`${id} request ${n}: ${errorText(error)}`);
  });
};

export const watcher = (setup: WatchSetup) => {
  const { home } = setup;
  const now = setup.now ?? Date.now;
  const busy = new Map<string, Promise<void>>();
  const fetched = new Map<string, number>();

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
      const next = sentFirst(changes.map((change) => carryToNewest(change, join(home, 'runs', repo, change))));
      if (next) busy.set(repo, shipAndReport(setup, repo, next).finally(() => busy.delete(repo)));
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

export type WatchHost = {
  spawnWatcher(log: string): number;
  isWatcher(pid: number): boolean;
  stop(pid: number): Promise<void>;
};

export const watchControl = (home: string, host: WatchHost, say: (line: string) => void) => {
  const pidFile = join(home, 'watch.pid');
  const log = join(home, 'watch.log');

  const running = (): number | undefined => {
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : undefined;
    return pid && host.isWatcher(pid) ? pid : undefined;
  };

  return {
    running,

    up(quiet = false) {
      const pid = running();
      if (pid !== undefined) {
        if (!quiet) say(`watcher already running, pid ${pid}`);
        return;
      }
      mkdirSync(home, { recursive: true });
      const started = host.spawnWatcher(log);
      writeFileSync(pidFile, `${started}\n`);
      say(`watcher running, pid ${started}, log ${log}; it ${shipping(home)}`);
    },

    async down() {
      const pid = running();
      if (pid === undefined) {
        say('watcher was not running');
      } else {
        say(`stopping watcher pid ${pid}; it first lets an attempt in progress end`);
        await host.stop(pid);
        say('watcher stopped');
      }
      rmSync(pidFile, { force: true });
    },

    status(): string {
      const pid = running();
      return pid === undefined ? 'watcher not running' : `watcher running, pid ${pid}, log ${log}; it ${shipping(home)}`;
    },
  };
};
