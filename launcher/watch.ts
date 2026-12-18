import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const autoShipFile = (home: string) => join(home, 'auto-ship');

export const autoShipRepos = (home: string): string[] => {
  const file = autoShipFile(home);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').map((line) => line.replace(/#.*/, '').trim()).filter(Boolean);
};

export const writeAnswer = (inbox: string, n: number, body: Record<string, unknown>) => {
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, `${n}.json.tmp`), `${JSON.stringify(body)}\n`);
  renameSync(join(inbox, `${n}.json.tmp`), join(inbox, `${n}.json`));
};

export const shipping = (home: string) => {
  const repos = autoShipRepos(home);
  return repos.length > 0 ? `ships ${repos.join(', ')}` : `ships the repos ${autoShipFile(home)} lists, and it lists none`;
};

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

export const watcher = (setup: WatchSetup) => {
  const { home, say } = setup;
  const now = setup.now ?? Date.now;
  const busy = new Map<string, Promise<void>>();
  const fetched = new Map<string, number>();

  const runs = (repo: string): string[] => {
    const root = join(home, 'runs', repo);
    if (!existsSync(root)) return [];
    return readdirSync(root).filter((change) => existsSync(join(root, change, 'run.json')));
  };

  const pending = (dir: string): number[] => {
    const outbox = join(dir, 'out');
    if (!existsSync(outbox)) return [];
    return readdirSync(outbox).map((name) => /^(\d+)\.json$/.exec(name)?.[1]).filter((n) => n !== undefined).map(Number)
      .filter((n) => !existsSync(join(dir, 'in', `${n}.json`))).sort((a, b) => a - b);
  };

  const sent = (dir: string, n: number) => statSync(join(dir, 'out', `${n}.json`)).mtimeMs;

  const begin = (repo: string, change: string, dir: string, n: number) => {
    const id = `${repo}/${change}`;
    say(`${id} request ${n}`);
    const log = join(dir, 'in', `${n}.log`);
    rmSync(log, { force: true });
    const finished = setup.ship(id, n, log).done.then(() => {
      const answer = join(dir, 'in', `${n}.json`);
      const result: { result?: string; reason?: string; commit?: string } = existsSync(answer)
        ? JSON.parse(readFileSync(answer, 'utf8')) : { result: 'failed', reason: `ship ended without an answer; its output is in ${log}` };
      say(`${id} request ${n}: ${result.result}${result.commit ? ` ${result.commit.slice(0, 7)}` : ''}`
        + `${result.reason ? `: ${result.reason}` : ''}`);
      if (result.result === 'stuck') setup.notify(`${id} is stuck: ${result.reason ?? ''}`);
    }, (error: unknown) => {
      say(`${id} request ${n}: ${error instanceof Error ? error.message : String(error)}`);
    }).finally(() => {
      busy.delete(repo);
    });
    busy.set(repo, finished);
  };

  const pass = () => {
    for (const repo of autoShipRepos(home)) {
      const changes = runs(repo);
      for (const change of changes) {
        const inbox = join(home, 'runs', repo, change, 'in');
        if (existsSync(inbox)) writeFileSync(join(inbox, 'watching'), `${new Date(now()).toISOString()}\n`);
      }
      if (busy.has(repo)) continue;
      if (now() - (fetched.get(repo) ?? 0) >= fetchEveryMs) {
        fetched.set(repo, now());
        try {
          setup.fetch(repo);
        } catch (error) {
          say(`fetching the mirror of ${repo} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const waiting = changes.flatMap((change) => {
        const dir = join(home, 'runs', repo, change);
        const requests = pending(dir);
        const newest = requests.at(-1);
        if (newest === undefined) return [];
        for (const older of requests.slice(0, -1)) writeAnswer(join(dir, 'in'), older, { result: 'carried', by: newest });
        return [{ change, dir, n: newest, at: sent(dir, newest) }];
      }).sort((a, b) => a.at - b.at);
      const first = waiting[0];
      if (first) begin(repo, first.change, first.dir, first.n);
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
