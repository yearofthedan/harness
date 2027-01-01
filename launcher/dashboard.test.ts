import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Activity } from './domain/activity.js';
import type { SessionTail } from './domain/session.ts';
import type { LessonInbox } from './domain/lessons.ts';
import { dashboard, type Request } from './dashboard.ts';
import { script } from './dashboard-shell.ts';
import type { Worker } from './app/workers/harness.ts';

const tools = { omp: '19.6.1', bun: '1.4.5', snippets: 'fed4321cba', harness: '9876abc54' };
const ship = { at: '2026-12-17T09:21:40Z', head: 'h', target: 'main', main: 'm', result: 'shipped' as const, commit: 'e81f03a9' };
const running: Worker = { id: 'warp/hopeful-otter', repo: 'warp', state: 'running', ships: [ship], requests: [], age: '2 hours ago', base: 'aaaaaaa1', tools, toolHistory: [tools, tools], oldImage: true, oldSettings: false, oomKilled: true, links: ['http://127.0.0.1:4173'], hosts: [], refused: [] };
const stopped: Worker = { id: 'warp/quiet-fern', repo: 'warp', state: 'stopped', ships: [], requests: [], base: 'ccccccc3', tools, toolHistory: [tools], oldImage: false, oldSettings: false, oomKilled: false, links: [], hosts: [], refused: [] };
const stuck: Worker = { id: 'warp/brave-yak', repo: 'warp', state: 'stuck', stuck: 'rebase onto main 91ab2e4 conflicts in src/load.ts', ships: [], requests: [], base: 'bbbbbbb2', tools, toolHistory: [tools], oldImage: false, oldSettings: false, oomKilled: false, links: [], hosts: [], refused: [] };

const shipping: Worker = { ...running, id: 'snippets/calm-heron', repo: 'snippets', ships: [], requests: [
  { n: 4, sent: 0, done: false },
  { n: 3, sent: 0, done: false, answer: { result: 'failed', reason: 'the check failed' } },
  { n: 2, sent: 0, done: false, answer: { result: 'carried', by: 3 } },
  { n: 1, sent: 0, done: false, answer: { result: 'shipped', commit: 'e81f03a9' } },
] };

const outputs: Record<string, string> = { 'snippets/calm-heron#4': 'running ./do check\n<lint>', 'snippets/calm-heron#3': 'check failed\n' };

const reach = { hosts: '# npm\nregistry.npmjs.org\n', grants: ['anthropic/*'], roles: { default: 'anthropic/a:high' } };

const board = (runs: Activity[] = [], live: number[] = [], workers: Worker[] = [running, stuck], listed: string[] = ['warp'], lessons: LessonInbox[] = [], tails: Record<string, SessionTail> = {}) => {
  const spawned: string[][] = [];
  const switched: [string, boolean][] = [];
  const clock = 20_000;
  const control = dashboard({
    token: 'secret',
    port: 7777,
    workers: () => workers,
    gateway: async () => ['broker running, pid 501', 'gateway harness-gateway running'],
    peek: (id) => ({ files: id === running.id ? ['sessions/--work--/2026_abc.jsonl'] : [], tail: tails[id] }),
    transcript: () => Buffer.from('<html>transcript</html>'),
    now: () => clock,
    activities: () => runs,
    alive: (pid) => live.includes(pid),
    spawn: (argv, output) => {
      spawned.push(argv);
      output('ok\n');
      return 42;
    },
    reach: () => reach,
    lessons: () => lessons,
    autoShip: () => listed,
    setAutoShip: (repo, on) => switched.push([repo, on]),
    requestOutput: (id, n) => outputs[`${id}#${n}`],
  });
  const ask = (method: string, url: string, extra: Partial<Request> = {}) => control.handle({
    method, url, body: '', ...extra,
    headers: { host: '127.0.0.1:7777', cookie: 'harness_token=secret', ...extra.headers },
  });
  return { control, spawned, switched, ask };
};

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

describe('dashboard', () => {
  it('points a stopped worker to harness attach', async () => {
    const body = String((await board([], [], [stopped]).ask('GET', '/')).body);
    assert.match(body, /stopped<\/b><br><small>harness attach starts it<\/small>/);
  });

  it('trades the printed link for a cookie, and refuses a browser without it', async () => {
    const { ask } = board();
    const first = await ask('GET', '/?token=secret', { headers: { cookie: undefined } });
    assert.equal(first.status, 303);
    assert.match(first.headers['set-cookie'] ?? '', /harness_token=secret; HttpOnly; SameSite=Strict/);
    assert.equal((await ask('GET', '/', { headers: { cookie: undefined } })).status, 403);
    assert.equal((await ask('GET', '/?token=wrong', { headers: { cookie: 'harness_token=wrong' } })).status, 403);
  });

  it('shows a worker whose record names no harness version', async () => {
    const { harness: _, ...recorded } = tools;
    const body = String((await board([], [], [{ ...running, tools: recorded }]).ask('GET', '/')).body);
    assert.match(body, /snippets fed4321/);
    assert.doesNotMatch(body, /· harness /);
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
    assert.match(body, /snippets fed4321 · harness 9876abc/);
    assert.match(body, /refreshed 1×/);
    assert.match(body, /old image: refresh moves it/);
    assert.match(body, /killed for lack of memory/);
    assert.match(body, /href="\/transcript\?change=warp%2Fhopeful-otter&amp;session=sessions%2F--work--%2F2026_abc\.jsonl"/);
    assert.match(body, /gateway harness-gateway running/);
    assert.match(body, /1 ship, last e81f03a to main at 2026-12-17T09:21:40Z/);
    assert.match(body, /stuck<\/b><br><small>rebase onto main 91ab2e4 conflicts in src\/load\.ts<\/small><br><small>inspect it with <code>harness attach warp\/brave-yak<\/code>/);
    const cards = body.split('<article').slice(1);
    assert.equal(cards.length, 2);
    for (const card of cards) {
      for (const action of ['refresh', 'ship', 'discard']) assert.match(card, new RegExp(`value="${action}"`));
    }
  });

  it('groups changes by repo, with the stuck ones first', async () => {
    const body = String((await board([], [], [stopped, running, shipping, stuck], []).ask('GET', '/')).body);
    const order = ['<h2>snippets</h2>', 'change=snippets%2Fcalm-heron', '<h2>warp</h2>', 'value="warp/brave-yak"',
      'value="warp/hopeful-otter"', 'value="warp/quiet-fern"'].map((text) => body.indexOf(text));
    assert.ok(!order.includes(-1));
    assert.deepEqual(order, order.toSorted((a, b) => a - b));
  });

  it('counts the changes in each state, and marks the header only while one is stuck', async () => {
    const some = String((await board([], [], [stopped, running, shipping, stuck]).ask('GET', '/')).body);
    assert.match(some, /<header class="alert">.*1 stuck, 2 running, 1 stopped/);
    const calm = String((await board([], [], [running]).ask('GET', '/')).body);
    assert.match(calm, /<header>.*1 running/);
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
    assert.match(body, /start: running/);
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
    assert.match(body, /refresh a: failed \(1\)/);
    assert.match(body, /✗ resolving versions <small>2s<\/small>/);
    assert.match(body, /npm error/);
    assert.match(body, /start: stopped/);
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

  it('shows each change\'s latest requests, with the output of the one shipping now', async () => {
    const body = String((await board([], [], [shipping]).ask('GET', '/')).body);
    assert.match(body, /n=4">#4<\/a> shipping<pre>running \.\/do check\n&#60;lint&#62;<\/pre>/);
    assert.match(body, /<a href="\/request\?change=snippets%2Fcalm-heron&amp;n=3">#3<\/a> failed: the check failed/);
    assert.match(body, /#2<\/a> carried by #3/);
    assert.match(body, /#1<\/a> shipped e81f03a/);
    assert.match(body, /http-equiv="refresh" content="3"/);
  });

  it('keeps only the request in hand on the card, and the latest lines of its output', async () => {
    const long = Array.from({ length: 30 }, (_, line) => `line ${line}.`).join('\n');
    outputs['snippets/long-log#1'] = long;
    const worker: Worker = { ...shipping, id: 'snippets/long-log', requests: [{ n: 1, sent: 0, done: false }] };
    const body = String((await board([], [], [worker]).ask('GET', '/')).body);
    assert.match(body, /<pre>line 22\./);
    assert.match(body, /line 29\.<\/pre>/);
    const [beforeMenu = '', menu = ''] = String((await board([], [], [shipping]).ask('GET', '/')).body).split('earlier requests');
    assert.doesNotMatch(beforeMenu, /#3<\/a>/);
    assert.match(menu, /#3<\/a> failed/);
  });

  it('puts refresh on the card only when the worker needs it', async () => {
    const refreshes = async (worker: Worker) =>
      String((await board([], [], [worker]).ask('GET', '/')).body).split('value="refresh"').length - 1;
    assert.equal(await refreshes(running), 2);
    assert.equal(await refreshes({ ...stopped, oldSettings: true }), 2);
    assert.equal(await refreshes(stopped), 1);
  });

  const said = (waiting: boolean, ...events: string[]): SessionTail => ({ title: 'Fix <load>', waiting, at: 20_000 - 180_000, events });
  const idle: Worker = { ...running, id: 'warp/amber-hare' };

  it('shows the end of each session, escaped, and refreshes quickly while an agent works', async () => {
    const tails = { [running.id]: said(false, 'I will run it.', '$ bash echo "<b>"') };
    const body = String((await board([], [], [running], [], [], tails).ask('GET', '/')).body);
    assert.match(body, /<b>Fix &#60;load&#62;<\/b> <small>3m ago<\/small><\/summary><pre>I will run it\.\n\$ bash echo &#34;&#60;b&#62;/);
    assert.doesNotMatch(body, /waiting for you/);
    assert.match(body, /http-equiv="refresh" content="3"/);
  });

  it('marks and counts the workers waiting for you, ahead of those still working', async () => {
    const tails = { [running.id]: said(false, 'on it'), [idle.id]: said(true, 'Done.') };
    const body = String((await board([], [], [running, idle], [], [], tails).ask('GET', '/')).body);
    assert.match(body, /2 running, 1 waiting for you/);
    assert.match(body, /<article class="running waiting"><h3>amber-hare<.*<article class="running"><h3>hopeful-otter</s);
  });

  it('does not call an agent waiting for its ship request to be waiting for you', async () => {
    const body = String((await board([], [], [shipping], [], [], { [shipping.id]: said(true, 'Sent.') }).ask('GET', '/')).body);
    assert.doesNotMatch(body, /waiting for you/);
  });

  it('shows the hosts a worker is allowed and those it was refused, each with its button, and takes a new one under more', async () => {
    const body = String((await board([], [], [{ ...running, hosts: ['api.example.com'], refused: ['<b>.com', 'cdn.example.com'] }]).ask('GET', '/')).body);
    assert.match(body, /also reaches <code>api\.example\.com<\/code>/);
    assert.match(body, /2 hosts refused, last <code>&#60;b&#62;\.com<\/code>/);
    assert.match(body, /value="allow"><input type="hidden" name="host" value="cdn\.example\.com">/);
    assert.match(body, /value="disallow"><input type="hidden" name="host" value="api\.example\.com">/);
    assert.match(body, /<input name="host" required/);
    assert.doesNotMatch(String((await board().ask('GET', '/')).body), /hosts? refused|also reaches/);
  });

  it('warns when a worker with hosts of its own ships by itself', async () => {
    const reaching = { ...running, hosts: ['api.example.com'] };
    assert.match(String((await board([], [], [reaching], ['warp']).ask('GET', '/')).body), /⚠ auto-ship is on/);
    assert.doesNotMatch(String((await board([], [], [reaching], []).ask('GET', '/')).body), /⚠ auto-ship is on/);
    assert.doesNotMatch(String((await board([], [], [running], ['warp']).ask('GET', '/')).body), /⚠ auto-ship is on/);
  });

  it('allows and disallows a host for one change, and nothing that is not a host name', async () => {
    const { ask, spawned } = board();
    const post = (action: string, host: string, change = running.id) =>
      ask('POST', '/action', { body: form({ token: 'secret', action, change, host }) });
    assert.equal((await post('allow', 'https://api.example.com/')).status, 303);
    assert.equal((await post('disallow', 'api.example.com')).status, 303);
    for (const host of ['--yes', '', '*.com', 'host.docker.internal']) assert.equal((await post('allow', host)).status, 400);
    assert.equal((await post('allow', 'api.example.com', 'warp/nope')).status, 400);
    assert.deepEqual(spawned, [['allow', running.id, 'api.example.com'], ['disallow', running.id, 'api.example.com']]);
  });

  it('says when a worker runs on old settings', async () => {
    const body = String((await board([], [], [{ ...stopped, oldSettings: true }]).ask('GET', '/')).body);
    assert.match(body, /old settings: refresh applies yours/);
  });

  it('lists the hosts and models workers can reach', async () => {
    const body = String((await board().ask('GET', '/')).body);
    const panel = body.slice(body.indexOf('hosts and models'));
    assert.match(panel, /<code>registry\.npmjs\.org<\/code>/);
    assert.doesNotMatch(panel, /# npm/);
    assert.match(panel, /<code>anthropic\/\*<\/code>/);
    assert.match(panel, /default<\/dt><dd><code>anthropic\/a:high/);
  });

  it('counts the incidents waiting to be assessed, and says where they are', async () => {
    const inboxes = [{ from: 'this machine', waiting: 1 }, { from: 'warp/brave-yak', waiting: 2 }];
    const body = String((await board([], [], [], [], inboxes).ask('GET', '/')).body);
    assert.match(body, /3 incidents waiting/);
    assert.match(body, /<dt>2<\/dt><dd>warp\/brave-yak<\/dd>/);
    assert.match(String((await board().ask('GET', '/')).body), /no incidents waiting/);
  });

  it('serves the output of a request the change has', async () => {
    const { ask } = board([], [], [shipping]);
    assert.match(String((await ask('GET', '/request?change=snippets%2Fcalm-heron&n=3')).body), /<pre>check failed\n<\/pre>/);
    assert.equal((await ask('GET', '/request?change=snippets%2Fcalm-heron&n=9')).status, 404);
    assert.equal((await ask('GET', '/request?change=warp%2Fhopeful-otter&n=3')).status, 404);
  });

  it('offers an auto-ship switch for each repo with a change or on the auto-ship list', async () => {
    const body = String((await board([], [], [shipping], ['warp']).ask('GET', '/')).body);
    assert.match(body, /value="snippets"><input type="hidden" name="on" value="1"><button class="switch" role="switch" aria-checked="false"/);
    assert.match(body, /value="warp"><input type="hidden" name="on" value="0"><button class="switch" role="switch" aria-checked="true"/);
  });

  it('switches auto-ship for a known repo only, with the page token', async () => {
    const { ask, switched } = board([], [], [shipping], ['warp']);
    const sent = (fields: Record<string, string>) => ask('POST', '/auto-ship', { headers: { origin: 'http://127.0.0.1:7777' }, body: form(fields) });
    assert.equal((await sent({ token: 'secret', repo: 'snippets', on: '1' })).status, 303);
    assert.equal((await sent({ token: 'secret', repo: 'warp', on: '0' })).status, 303);
    assert.equal((await sent({ token: 'secret', repo: 'elsewhere', on: '1' })).status, 400);
    assert.equal((await sent({ token: '', repo: 'snippets', on: '1' })).status, 403);
    assert.deepEqual(switched, [['snippets', true], ['warp', false]]);
  });
});

describe('the page script', () => {
  const page = (kept: Record<string, string> = {}) => {
    const stored = new Map(Object.entries(kept));
    const clicks: (() => void)[] = [];
    const fold = { id: 'run-1', open: false, querySelector: () => ({ addEventListener: (_: string, clicked: () => void) => clicks.push(clicked) }) };
    const state = { menuOpen: false, selecting: false, reloads: 0, tick: () => {} };
    const browser = {
      document: { querySelector: () => state.menuOpen ? {} : null, querySelectorAll: () => [fold] },
      sessionStorage: { getItem: (id: string) => stored.get(id) ?? null, setItem: (id: string, value: string) => stored.set(id, value) },
      addEventListener: () => {},
      setInterval: (tick: () => void) => { state.tick = tick; },
      getSelection: () => ({ isCollapsed: !state.selecting }),
      location: { reload: () => { state.reloads += 1; } },
    };
    new Function(...Object.keys(browser), script(3).replace(/<\/?script>/g, ''))(...Object.values(browser));
    return { state, fold, stored, click: () => clicks.forEach((clicked) => clicked()) };
  };

  it('reloads, but not under an open menu or a text selection', () => {
    const { state } = page();
    state.menuOpen = true;
    state.tick();
    state.menuOpen = false;
    state.selecting = true;
    state.tick();
    assert.equal(state.reloads, 0);
    state.selecting = false;
    state.tick();
    assert.equal(state.reloads, 1);
  });

  it('keeps each block that folds as the reader left it', () => {
    const { fold, stored, click } = page({ 'run-1': 'open' });
    assert.equal(fold.open, true);
    click();
    assert.equal(stored.get('run-1'), 'closed');
  });
});
