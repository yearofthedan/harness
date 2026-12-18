import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { autoShipRepos, watchControl, watcher, writeAnswer } from './watch.ts';

const setup = (repos = 'warp\n') => {
  const home = mkdtempSync(join(tmpdir(), 'harness-watch-'));
  writeFileSync(join(home, 'auto-ship'), repos);
  const shipped: string[] = [];
  const notified: string[] = [];
  const said: string[] = [];
  const fetched: string[] = [];
  const answers = new Map<string, Record<string, unknown>>();
  let finish = () => {};
  const w = watcher({
    home,
    ship: (id, n) => {
      shipped.push(`${id} ${n}`);
      return {
        done: new Promise<number>((resolve) => {
          finish = () => {
            const [repo = '', change = ''] = id.split('/');
            writeAnswer(join(home, 'runs', repo, change, 'in'), n, answers.get(`${id} ${n}`) ?? { result: 'shipped', commit: 'abcdef12' });
            resolve(0);
          };
        }),
      };
    },
    fetch: (repo) => fetched.push(repo),
    notify: (text) => notified.push(text),
    say: (line) => said.push(line),
    now: () => 120_000,
  });
  const run = (repo: string, change: string) => {
    const dir = join(home, 'runs', repo, change);
    mkdirSync(join(dir, 'out'), { recursive: true });
    mkdirSync(join(dir, 'in'), { recursive: true });
    writeFileSync(join(dir, 'run.json'), '{}');
    return dir;
  };
  const request = (dir: string, n: number, at: number) => {
    const file = join(dir, 'out', `${n}.json`);
    writeFileSync(file, '{"done":false}');
    utimesSync(file, at, at);
  };
  return { home, w, shipped, notified, said, fetched, answers, run, request, finish: () => finish() };
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('autoShipRepos', () => {
  it('reads one repo per line, skipping blanks and comments', () => {
    const { home } = setup('# trusted checks\nwarp\n\nsnippets  # its own harness\n');
    assert.deepEqual(autoShipRepos(home), ['warp', 'snippets']);
  });
});

describe('watcher', () => {
  it('marks workers of listed repos as watched, and fetches those repos\' mirrors', () => {
    const { w, run, fetched } = setup();
    const warp = run('warp', 'a');
    const other = run('weaver', 'b');
    w.pass();
    assert.ok(existsSync(join(warp, 'in', 'watching')));
    assert.equal(existsSync(join(other, 'in', 'watching')), false);
    assert.deepEqual(fetched, ['warp']);
  });

  it('ships the request that arrived first, one at a time per repo', async () => {
    const { w, run, request, shipped, finish } = setup();
    request(run('warp', 'late'), 1, 200);
    request(run('warp', 'early'), 1, 100);
    w.pass();
    w.pass();
    assert.deepEqual(shipped, ['warp/early 1']);
    finish();
    await settle();
    w.pass();
    assert.deepEqual(shipped, ['warp/early 1', 'warp/late 1']);
  });

  it('ships a worker\'s newest request and answers the older ones as carried by it', () => {
    const { w, run, request, shipped } = setup();
    const dir = run('warp', 'a');
    request(dir, 1, 100);
    request(dir, 2, 100);
    w.pass();
    assert.deepEqual(shipped, ['warp/a 2']);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'in', '1.json'), 'utf8')), { result: 'carried', by: 2 });
  });

  it('leaves answered requests alone', () => {
    const { w, run, request, shipped } = setup();
    const dir = run('warp', 'a');
    request(dir, 1, 100);
    writeAnswer(join(dir, 'in'), 1, { result: 'shipped' });
    w.pass();
    assert.deepEqual(shipped, []);
  });

  it('notifies when an attempt leaves the worker stuck', async () => {
    const { w, run, request, answers, notified, finish } = setup();
    request(run('warp', 'a'), 1, 100);
    answers.set('warp/a 1', { result: 'stuck', reason: 'rebase onto main 91ab2e4 conflicts in notes.md' });
    w.pass();
    finish();
    await settle();
    assert.deepEqual(notified, ['warp/a is stuck: rebase onto main 91ab2e4 conflicts in notes.md']);
  });
});

describe('watchControl', () => {
  it('starts the watcher once, records its pid, and stops it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-watch-'));
    const live = new Set<number>();
    const said: string[] = [];
    const control = watchControl(home, {
      spawnWatcher: () => {
        live.add(42);
        return 42;
      },
      isWatcher: (pid) => live.has(pid),
      stop: async (pid) => {
        live.delete(pid);
      },
    }, (line) => said.push(line));
    assert.equal(control.status(), 'watcher not running');
    control.up();
    control.up(true);
    assert.equal(readFileSync(join(home, 'watch.pid'), 'utf8'), '42\n');
    assert.match(control.status(), /^watcher running, pid 42, .*ships the repos .*auto-ship lists, and it lists none$/);
    await control.down();
    assert.equal(control.status(), 'watcher not running');
    assert.equal(said.filter((line) => line.startsWith('watcher running')).length, 1);
  });
});
