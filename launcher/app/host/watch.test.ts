import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { autoShipList } from '../../adapters/files/auto-ship.ts';
import { writeAnswer } from '../../adapters/files/requests.ts';
import { runFiles } from '../../adapters/files/runs.ts';
import { watcher } from './watch.ts';

const setup = (repos = 'warp\n') => {
  const home = mkdtempSync(join(tmpdir(), 'harness-watch-'));
  writeFileSync(join(home, 'auto-ship'), repos);
  const shipped: string[] = [];
  const notified: string[] = [];
  const said: string[] = [];
  const fetched: string[] = [];
  const answers = new Map<string, Record<string, unknown>>();
  let finish = (_answered: boolean) => {};
  const clock = { now: 120_000 };
  const w = watcher({
    runs: runFiles(home),
    autoShip: autoShipList(home),
    ship: (id, n) => {
      shipped.push(`${id} ${n}`);
      return {
        done: new Promise<number>((resolve) => {
          finish = (answered) => {
            const [repo = '', change = ''] = id.split('/');
            if (answered) writeAnswer(join(home, 'runs', repo, change, 'in'), n, answers.get(`${id} ${n}`) ?? { result: 'shipped', commit: 'abcdef12' });
            resolve(answered ? 0 : 1);
          };
        }),
      };
    },
    fetch: (repo) => fetched.push(repo),
    notify: (text) => notified.push(text),
    say: (line) => said.push(line),
    now: () => clock.now,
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
  return { home, w, shipped, notified, said, fetched, answers, run, request, clock, finish: (answered = true) => finish(answered) };
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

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

describe('a done request whose ship retired the worker', () => {
  it('reports done from the kept history, since retiring removes the run and its answer', async () => {
    const { home, w, run, request, said, finish } = setup();
    const dir = run('warp', 'a');
    request(dir, 1, 100);
    w.pass();
    rmSync(dir, { recursive: true });
    mkdirSync(join(home, 'history', 'warp', 'a'), { recursive: true });
    finish(false);
    await settle();
    await settle();
    assert.equal(said.at(-1), `warp/a request 1: done; its worker is retired and its history is in ${join(home, 'history', 'warp', 'a')}`);
  });
});

describe('a request that ends without an answer', () => {
  it('waits a minute before the watcher tries it again', async () => {
    const { w, run, request, shipped, said, clock, finish } = setup();
    request(run('warp', 'a'), 1, 100);
    w.pass();
    finish(false);
    await settle();
    await settle();
    assert.match(said.at(-1) ?? '', /^warp\/a request 1 ended without an answer; .* tries it again in a minute\.$/);
    w.pass();
    clock.now += 59_000;
    w.pass();
    assert.deepEqual(shipped, ['warp/a 1']);
    clock.now += 1_000;
    w.pass();
    assert.deepEqual(shipped, ['warp/a 1', 'warp/a 1']);
  });
});
