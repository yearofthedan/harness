import { timingSafeEqual } from 'node:crypto';
import type { Activity } from './activity.ts';
import { oomKilledNote, stepPrefix, stoppedNote, type Worker } from './app/harness.ts';
import { shipped } from './domain/run.ts';
import type { ShipRequest } from './requests.ts';

type DashboardSetup = {
  token: string;
  port: number;
  workers: () => Worker[];
  gateway: () => Promise<string[]>;
  sessions: (id: string) => string[];
  transcript: (id: string, session: string) => Buffer;
  activities: () => Activity[];
  alive: (pid: number) => boolean;
  spawn: (argv: string[], output: (chunk: string) => void) => number | undefined;
  autoShip: () => string[];
  setAutoShip: (repo: string, on: boolean) => void;
  requestOutput: (id: string, n: number) => string | undefined;
  now?: () => number;
};

export type Request = { method: string; url: string; headers: Record<string, string | undefined>; body: string };
type Response = { status: number; headers: Record<string, string>; body: string | Buffer };

const actions: Record<string, { branch: boolean; argv: (id: string) => string[] }> = {
  refresh: { branch: false, argv: (id) => ['refresh', id] },
  ship: { branch: true, argv: (id) => ['ship', id] },
  discard: { branch: false, argv: (id) => ['discard', id] },
};

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const same = (a: string | undefined, b: string) =>
  a !== undefined && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const cookie = (header: string | undefined) =>
  header?.split(';').map((part) => part.trim().split('=')).find(([name]) => name === 'harness_token')?.[1];

const page = (status: number, body: string | Buffer, headers: Record<string, string> = {}): Response =>
  ({ status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers }, body });

const shortTools = (worker: Worker) => {
  const { omp, bun, ponytail, snippets } = worker.tools;
  return `omp ${escape(omp)}<br>bun ${escape(bun)}<br>ponytail ${escape(ponytail.slice(0, 7))}<br>`
    + `snippets ${escape(snippets.slice(0, 7))}`;
};

export const dashboard = (setup: DashboardSetup) => {
  const { token, port } = setup;
  const outputs = new Map<number, string>();
  const now = setup.now ?? Date.now;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];

  const launch = (argv: string[]) => {
    let output = '';
    let known: number | undefined;
    known = setup.spawn(argv, (chunk) => {
      output += chunk;
      if (known !== undefined) outputs.set(known, output);
    });
    if (known !== undefined) outputs.set(known, output);
  };

  const hiddenToken = `<input type="hidden" name="token" value="${token}">`;

  const requestLink = (worker: Worker, n: number, text: string) =>
    `<a href="/request?change=${encodeURIComponent(worker.id)}&amp;n=${n}">${escape(text)}</a>`;

  const shownRequests = 5;

  const request = (worker: Worker, asked: ShipRequest) => {
    const label = `#${asked.n}${asked.done ? ' (final)' : ''}`;
    if (asked.answer === undefined) {
      const output = setup.requestOutput(worker.id, asked.n);
      if (output === undefined) return `${escape(label)} waiting`;
      return `<details open><summary>${escape(label)} shipping</summary><pre>${escape(output)}</pre></details>`;
    }
    const { result, commit, reason, by } = asked.answer;
    const detail = commit ? ` ${commit.slice(0, 7)}` : by !== undefined ? ` by #${by}` : reason ? `: ${reason}` : '';
    return `${requestLink(worker, asked.n, label)} ${escape(result)}${escape(detail)}`;
  };

  const requests = (worker: Worker) => worker.requests.length === 0 ? '<small>none yet</small>'
    : worker.requests.slice(0, shownRequests).map((asked) => request(worker, asked)).join('<br>');

  const stuckNote = (worker: Worker) => worker.stuck === undefined ? ''
    : `<br><small>${escape(worker.stuck)}</small><br><small>inspect it with <code>harness attach ${escape(worker.id)}</code></small>`;

  const repos = (workers: Worker[], listed: string[]) => [...new Set([...workers.map((worker) => worker.repo), ...listed])].sort();

  const autoShipForms = (workers: Worker[]) => {
    const listed = setup.autoShip();
    return repos(workers, listed).map((repo) => {
      const on = listed.includes(repo);
      return `<form method="post" action="/auto-ship">${hiddenToken}<input type="hidden" name="repo" value="${escape(repo)}">`
        + `<input type="hidden" name="on" value="${on ? 0 : 1}">${escape(repo)}: ${on ? 'the watcher ships it' : 'you ship it by hand'} `
        + `<button>${on ? 'stop auto-ship' : 'auto-ship'}</button></form>`;
    }).join('<br>');
  };

  const row = (worker: Worker, sessions: string[]) => {
    const buttons = Object.entries(actions).map(([name, action]) =>
      `<form method="post" action="/action">${hiddenToken}`
      + `<input type="hidden" name="change" value="${escape(worker.id)}"><input type="hidden" name="action" value="${name}">`
      + (action.branch ? '<input name="branch" placeholder="branch (main if empty)" size="18">' : '')
      + `<button>${name}</button></form>`).join('');
    const links = sessions.map((session) =>
      `<a href="/transcript?change=${encodeURIComponent(worker.id)}&amp;session=${encodeURIComponent(session)}">`
      + `${escape(session.split('/').at(-1) ?? session)}</a>`).join('<br>');
    const opens = worker.links.map((url) => `<br><a href="${escape(url)}">${escape(url)}</a>`).join('');
    return `<tr><td><b>${escape(worker.id)}</b><br><small>from ${escape(worker.base.slice(0, 7))}</small>${opens}</td>`
      + `<td>${escape(worker.state)}${stuckNote(worker)}`
      + `${worker.state === 'stopped' ? `<br><small>${stoppedNote}</small>` : ''}${worker.oldImage ? '<br><small>old image: refresh moves it</small>' : ''}`
      + `${worker.oomKilled ? `<br><small>${oomKilledNote}</small>` : ''}<br><small>${escape(shipped(worker.ships))}</small></td><td>${escape(worker.age ?? '')}</td><td>${shortTools(worker)}`
      + `${worker.toolHistory.length > 1 ? `<br><small>refreshed ${worker.toolHistory.length - 1}×</small>` : ''}</td>`
      + `<td>${requests(worker)}</td><td>${links || '<small>none yet</small>'}</td><td>${buttons}</td></tr>`;
  };

  const status = (activity: Activity) => activity.exit !== undefined ? (activity.exit === 0 ? 'done' : `failed (${activity.exit})`)
    : setup.alive(activity.pid) ? 'running' : 'stopped';

  const steps = (activity: Activity, state: string) => {
    const marks = activity.lines.filter((line) => line.text.startsWith(stepPrefix));
    if (marks.length === 0) return '';
    const end = state === 'running' ? now() : (activity.lines.at(-1)?.at ?? now());
    const items = marks.map((step, index) => {
      const last = index === marks.length - 1;
      const ended = last ? (state === 'running' ? undefined : end) : marks[index + 1]?.at;
      const mark = ended === undefined ? '⏳' : last && state !== 'done' ? '✗' : '✓';
      const seconds = Math.round(((ended ?? end) - step.at) / 1000);
      return `<li>${mark} ${escape(step.text.slice(stepPrefix.length))} <small>${seconds}s</small></li>`;
    });
    return `<ol class="steps">${items.join('')}</ol>`;
  };

  const run = (activity: Activity) => {
    const state = status(activity);
    const said = activity.lines.filter((line) => !line.text.startsWith(stepPrefix)).map((line) => line.text).join('\n');
    const output = outputs.get(activity.pid) ?? said;
    const when = new Date(activity.started).toLocaleTimeString();
    return `<details${state === 'running' ? ' open' : ''}><summary>${escape(when)} harness ${escape(activity.argv.join(' '))}: `
      + `${escape(state)}</summary>${steps(activity, state)}${output ? `<pre>${escape(output)}</pre>` : ''}</details>`;
  };

  const home = async (): Promise<Response> => {
    const workers = setup.workers();
    const sessions = (id: string) => {
      try {
        return setup.sessions(id);
      } catch {
        return [];
      }
    };
    const runs = setup.activities();
    const busy = runs.some((activity) => status(activity) === 'running')
      || workers.some((worker) => worker.requests.some((asked) => asked.answer === undefined));
    const runList = runs.map(run).join('');
    return page(200, `<!DOCTYPE html><html><head><meta charset="utf-8"><title>harness</title>
<meta http-equiv="refresh" content="${busy ? 3 : 15}">
<style>body{font:14px system-ui;margin:2em}table{border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:.5em;
text-align:left;vertical-align:top}form{display:inline-block;margin:0 .3em .3em 0}pre{background:#f4f4f4;padding:.5em;
white-space:pre-wrap}.steps{list-style:none;padding:0}</style></head><body>
<h1>harness</h1><p>${(await setup.gateway()).map(escape).join('<br>')}</p>
<h2>auto-ship</h2><p>${autoShipForms(workers) || '<small>no repos yet</small>'}</p>
<table><tr><th>change</th><th>state</th><th>age</th><th>tools</th><th>requests</th><th>transcripts</th><th>actions</th></tr>
${workers.map((worker) => row(worker, sessions(worker.id))).join('\n')}</table>
${workers.length === 0 ? '<p>No changes yet: harness start in a checkout.</p>' : ''}
<h2>runs</h2><p><small>every harness command that changes something, from here or a terminal</small></p>
${runList || '<p>none yet</p>'}</body></html>`);
  };

  return {

    async handle(request: Request): Promise<Response> {
      if (!hosts.includes(request.headers.host ?? '')) return page(421, 'harness dashboard answers only on 127.0.0.1');
      const url = new URL(request.url, `http://${request.headers.host}`);
      const given = url.searchParams.get('token') ?? undefined;
      if (request.method === 'GET' && url.pathname === '/' && same(given, token)) {
        return page(303, '', { location: '/', 'set-cookie': `harness_token=${token}; HttpOnly; SameSite=Strict; Path=/` });
      }
      if (!same(cookie(request.headers.cookie), token)) return page(403, 'Open the link harness dashboard printed.');

      if (request.method === 'GET' && url.pathname === '/') return home();
      if (request.method === 'GET' && url.pathname === '/transcript') {
        const id = url.searchParams.get('change') ?? '';
        const session = url.searchParams.get('session') ?? '';
        if (!setup.workers().some((worker) => worker.id === id) || !setup.sessions(id).includes(session)) {
          return page(404, 'no such transcript');
        }
        return page(200, setup.transcript(id, session));
      }
      if (request.method === 'GET' && url.pathname === '/request') {
        const id = url.searchParams.get('change') ?? '';
        const n = Number(url.searchParams.get('n'));
        const worker = setup.workers().find((candidate) => candidate.id === id);
        const output = worker?.requests.some((asked) => asked.n === n) ? setup.requestOutput(id, n) : undefined;
        if (output === undefined) return page(404, 'no such request output');
        return page(200, `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escape(id)} #${n}</title></head>`
          + `<body><pre>${escape(output)}</pre></body></html>`);
      }
      if (request.method !== 'POST') return page(404, 'not found');
      const origin = request.headers.origin;
      if (origin !== undefined && !hosts.map((host) => `http://${host}`).includes(origin)) return page(403, 'cross-site request');
      const form = new URLSearchParams(request.body);
      if (!same(form.get('token') ?? undefined, token)) return page(403, 'missing token');
      if (url.pathname === '/auto-ship') {
        const repo = form.get('repo') ?? '';
        if (!repos(setup.workers(), setup.autoShip()).includes(repo)) return page(400, 'not a repo with a change or on the auto-ship list');
        setup.setAutoShip(repo, form.get('on') === '1');
        return page(303, '', { location: '/' });
      }
      if (url.pathname === '/action') {
        const action = actions[form.get('action') ?? ''];
        const id = form.get('change') ?? '';
        const worker = setup.workers().find((candidate) => candidate.id === id);
        if (!action || !worker) return page(400, 'unknown action or change');
        const branch = action.branch ? (form.get('branch') ?? '').trim() : '';
        launch([...action.argv(id), ...(branch ? [`--branch=${branch}`] : [])]);
        return page(303, '', { location: '/' });
      }
      return page(404, 'not found');
    },
  };
};
