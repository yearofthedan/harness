import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dashboard, type Request } from './dashboard.ts';
import type { Worker } from './harness.ts';

const tools = { omp: '19.6.1', bun: '1.4.5', ponytail: 'abc1234def', devSkills: 'fed4321cba' };
const running: Worker = { id: 'warp/hopeful-otter', state: 'running', age: '2 hours ago', base: 'aaaaaaa1', tools, toolHistory: [tools, tools], oldImage: true };
const finished: Worker = { id: 'warp/brave-yak', state: 'finished', base: 'bbbbbbb2', tools, toolHistory: [tools], oldImage: false };

const board = (script: { chunks: string[]; exit?: number } = { chunks: ['ok\n'], exit: 0 }) => {
  const spawned: string[][] = [];
  let clock = 0;
  const control = dashboard({
    token: 'secret',
    port: 7777,
    workers: () => [running, finished],
    gateway: async () => ['broker running, pid 501', 'gateway harness-gateway running'],
    sessions: (id) => (id === running.id ? ['sessions/--work--/2026_abc.jsonl'] : []),
    transcript: () => Buffer.from('<html>transcript</html>'),
    now: () => clock,
    spawn: (argv, output, exit) => {
      spawned.push(argv);
      for (const chunk of script.chunks) {
        clock += 4000;
        output(chunk);
      }
      if (script.exit !== undefined) exit(script.exit);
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

  it('shows each change with its state, age, tools, transcripts and the actions its state allows', async () => {
    const body = String((await board().ask('GET', '/')).body);
    assert.match(body, /warp\/hopeful-otter/);
    assert.match(body, /2 hours ago/);
    assert.match(body, /omp 19\.6\.1/);
    assert.match(body, /dev-skills fed4321/);
    assert.match(body, /refreshed 1×/);
    assert.match(body, /old image: refresh moves it/);
    assert.match(body, /href="\/transcript\?change=warp%2Fhopeful-otter&amp;session=sessions%2F--work--%2F2026_abc\.jsonl"/);
    assert.match(body, /gateway harness-gateway running/);
    const [runningRow = '', finishedRow = ''] = body.split('<tr>').slice(2);
    assert.match(runningRow, /value="ship"/);
    assert.doesNotMatch(runningRow, /value="publish"/);
    assert.match(finishedRow, /value="publish"/);
    assert.doesNotMatch(finishedRow, /value="refresh"/);
  });

  it('runs an action through the CLI and lists its output', async () => {
    const { ask, spawned } = board();
    const answer = await ask('POST', '/action', {
      headers: { origin: 'http://127.0.0.1:7777' },
      body: form({ token: 'secret', change: running.id, action: 'ship', branch: '274-fix' }),
    });
    assert.equal(answer.status, 303);
    assert.deepEqual(spawned, [['ship', 'warp/hopeful-otter', '--branch=274-fix']]);
    assert.match(String((await ask('GET', '/')).body), /harness ship warp\/hopeful-otter --branch=274-fix: done/);
  });

  it('shows the steps an action reports, with how long each took', async () => {
    const { ask } = board({ chunks: ['… fetching the mirror of warp\n… starting wor', 'ker\nnoise\n… omp 19.6.1\n'] });
    await ask('POST', '/action', { body: form({ token: 'secret', change: running.id, action: 'refresh' }) });
    const body = String((await ask('GET', '/')).body);
    assert.match(body, /✓ fetching the mirror of warp <small>4s<\/small>/);
    assert.match(body, /✓ starting worker <small>0s<\/small>/);
    assert.match(body, /⏳ omp 19\.6\.1/);
    assert.match(body, /http-equiv="refresh"/);
  });

  it('marks the step an action failed on', async () => {
    const { ask } = board({ chunks: ['… resolving versions\n', 'npm error\n'], exit: 1 });
    await ask('POST', '/action', { body: form({ token: 'secret', change: running.id, action: 'refresh' }) });
    assert.match(String((await ask('GET', '/')).body), /✗ resolving versions/);
  });

  it('refuses an action from another site or without the page token', async () => {
    const { ask, spawned } = board();
    const fields = { token: 'secret', change: running.id, action: 'finish' };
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
