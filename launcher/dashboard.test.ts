import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Activity } from './activity.ts';
import { dashboard, type Request } from './dashboard.ts';
import type { Worker } from './harness.ts';

const tools = { omp: '19.6.1', bun: '1.4.5', ponytail: 'abc1234def', snippets: 'fed4321cba' };
const ship = { at: '2026-12-17T09:21:40Z', head: 'h', target: 'main', main: 'm', result: 'shipped' as const, commit: 'e81f03a9' };
const running: Worker = { id: 'warp/hopeful-otter', state: 'running', ships: [ship], age: '2 hours ago', base: 'aaaaaaa1', tools, toolHistory: [tools, tools], oldImage: true, oomKilled: true, links: ['http://127.0.0.1:4173'] };
const stopped: Worker = { id: 'warp/quiet-fern', state: 'stopped', ships: [], base: 'ccccccc3', tools, toolHistory: [tools], oldImage: false, oomKilled: false, links: [] };
const stuck: Worker = { id: 'warp/brave-yak', state: 'stuck', stuck: 'rebase onto main 91ab2e4 conflicts in src/load.ts', ships: [], base: 'bbbbbbb2', tools, toolHistory: [tools], oldImage: false, oomKilled: false, links: [] };

const board = (runs: Activity[] = [], live: number[] = [], workers: Worker[] = [running, stuck]) => {
  const spawned: string[][] = [];
  const clock = 20_000;
  const control = dashboard({
    token: 'secret',
    port: 7777,
    workers: () => workers,
    gateway: async () => ['broker running, pid 501', 'gateway harness-gateway running'],
    sessions: (id) => (id === running.id ? ['sessions/--work--/2026_abc.jsonl'] : []),
    transcript: () => Buffer.from('<html>transcript</html>'),
    now: () => clock,
    activities: () => runs,
    alive: (pid) => live.includes(pid),
    spawn: (argv, output) => {
      spawned.push(argv);
      output('ok\n');
      return 42;
    },
  });
  const ask = (method: string, url: string, extra: Partial<Request> = {}) => control.handle({
    method, url, body: '', ...extra,
    headers: { host: '127.0.0.1:7777', cookie: 'harness_token=secret', ...extra.headers },
  });
  return { control, spawned, ask };
};

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

describe('dashboard', () => {
  it('points a stopped worker to harness attach', async () => {
    const body = String((await board([], [], [stopped]).ask('GET', '/')).body);
    assert.match(body, /stopped<br><small>harness attach starts it<\/small>/);
  });

  it('trades the printed link for a cookie, and refuses a browser without it', async () => {
    const { ask } = board();
    const first = await ask('GET', '/?token=secret', { headers: { cookie: undefined } });
    assert.equal(first.status, 303);
    assert.match(first.headers['set-cookie'] ?? '', /harness_token=secret; HttpOnly; SameSite=Strict/);
    assert.equal((await ask('GET', '/', { headers: { cookie: undefined } })).status, 403);
    assert.equal((await ask('GET', '/?token=wrong', { headers: { cookie: 'harness_token=wrong' } })).status, 403);
  });

  it('answers only to its own host name, so another site cannot rebind to it', async () => {
    const { ask } = board();
    assert.equal((await ask('GET', '/', { headers: { host: 'evil.example:7777' } })).status, 421);
  });

  it('shows each change with its state, ships, age, ports, tools, transcripts and its actions', async () => {
    const body = String((await board().ask('GET', '/')).body);
    assert.match(body, /warp\/hopeful-otter/);
    assert.match(body, /<a href="http:\/\/127\.0\.0\.1:4173">/);
    assert.match(body, /2 hours ago/);
    assert.match(body, /omp 19\.6\.1/);
    assert.match(body, /snippets fed4321/);
    assert.match(body, /refreshed 1×/);
    assert.match(body, /old image: refresh moves it/);
    assert.match(body, /killed for lack of memory/);
    assert.match(body, /href="\/transcript\?change=warp%2Fhopeful-otter&amp;session=sessions%2F--work--%2F2026_abc\.jsonl"/);
    assert.match(body, /gateway harness-gateway running/);
    assert.match(body, /1 ship, last e81f03a to main at 2026-12-17T09:21:40Z/);
    assert.match(body, /stuck<br><small>rebase onto main 91ab2e4 conflicts in src\/load\.ts<\/small>/);
    const [runningRow = '', stuckRow = ''] = body.split('<tr>').slice(2);
    for (const row of [runningRow, stuckRow]) {
      for (const action of ['refresh', 'ship', 'discard']) assert.match(row, new RegExp(`value="${action}"`));
    }
  });

  it('runs an action through the CLI, sending the branch it was given', async () => {
    const { ask, spawned } = board();
    const answer = await ask('POST', '/action', {
      headers: { origin: 'http://127.0.0.1:7777' },
      body: form({ token: 'secret', change: running.id, action: 'ship', branch: '274-fix' }),
    });
    assert.equal(answer.status, 303);
    assert.deepEqual(spawned, [['ship', 'warp/hopeful-otter', '--branch=274-fix']]);
  });

  it('lists every recorded run with its steps and how long each took, refreshing quickly while one runs', async () => {
    const start: Activity = { file: 'f', argv: ['start'], pid: 7, started: 0, lines: [
      { at: 1000, text: '… fetching the mirror of warp' },
      { at: 5000, text: '… starting worker' },
      { at: 6000, text: '… omp 19.6.1' },
    ] };
    const body = String((await board([start], [7]).ask('GET', '/')).body);
    assert.match(body, /harness start: running/);
    assert.match(body, /✓ fetching the mirror of warp <small>4s<\/small>/);
    assert.match(body, /✓ starting worker <small>1s<\/small>/);
    assert.match(body, /⏳ omp 19\.6\.1 <small>14s<\/small>/);
    assert.match(body, /http-equiv="refresh" content="3"/);
  });

  it('marks the step a run failed on, and a run whose process went away as stopped', async () => {
    const failed: Activity = { file: 'f', argv: ['refresh', 'a'], pid: 8, started: 0, exit: 1,
      lines: [{ at: 1000, text: '… resolving versions' }, { at: 3000, text: 'npm error' }] };
    const gone: Activity = { file: 'g', argv: ['start'], pid: 9, started: 0, lines: [{ at: 1000, text: '… cloning' }] };
    const body = String((await board([failed, gone]).ask('GET', '/')).body);
    assert.match(body, /harness refresh a: failed \(1\)/);
    assert.match(body, /✗ resolving versions <small>2s<\/small>/);
    assert.match(body, /npm error/);
    assert.match(body, /harness start: stopped/);
    assert.match(body, /http-equiv="refresh" content="15"/);
  });

  it('refuses an action from another site or without the page token', async () => {
    const { ask, spawned } = board();
    const fields = { token: 'secret', change: running.id, action: 'ship' };
    assert.equal((await ask('POST', '/action', { headers: { origin: 'https://evil.example' }, body: form(fields) })).status, 403);
    assert.equal((await ask('POST', '/action', { body: form({ ...fields, token: '' }) })).status, 403);
    assert.equal((await ask('POST', '/action', { body: form({ ...fields, action: 'rm' }) })).status, 400);
    assert.deepEqual(spawned, []);
  });

  it('serves only transcripts a change has', async () => {
    const { ask } = board();
    const ok = await ask('GET', `/transcript?change=${encodeURIComponent(running.id)}&session=${encodeURIComponent('sessions/--work--/2026_abc.jsonl')}`);
    assert.equal(String(ok.body), '<html>transcript</html>');
    assert.equal((await ask('GET', `/transcript?change=${encodeURIComponent(running.id)}&session=..%2F..%2Fetc%2Fpasswd`)).status, 404);
  });
});
