import { timingSafeEqual } from 'node:crypto';
import { stepPrefix, type Worker } from './harness.ts';

export type Step = { name: string; started: number; ended?: number };
export type Job = { argv: string[]; output: string; steps: Step[]; exit?: number | null };


export type DashboardSetup = {
  token: string;
  port: number;
  workers: () => Worker[];
  gateway: () => Promise<string[]>;
  sessions: (id: string) => string[];
  transcript: (id: string, session: string) => Buffer;
  spawn: (argv: string[], output: (chunk: string) => void, exit: (code: number | null) => void) => void;
  now?: () => number;
};

export type Request = { method: string; url: string; headers: Record<string, string | undefined>; body: string };
export type Response = { status: number; headers: Record<string, string>; body: string | Buffer };

const actions: Record<string, { running: boolean; branch: boolean; argv: (id: string) => string[] }> = {
  refresh: { running: true, branch: false, argv: (id) => ['refresh', id] },
  ship: { running: true, branch: true, argv: (id) => ['ship', id] },
  finish: { running: true, branch: false, argv: (id) => ['finish', id, '--yes'] },
  verify: { running: false, branch: false, argv: (id) => ['verify', id] },
  publish: { running: false, branch: true, argv: (id) => ['publish', id] },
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
  const { omp, bun, ponytail, devSkills } = worker.tools;
  return `omp ${escape(omp)}<br>bun ${escape(bun)}<br>ponytail ${escape(ponytail.slice(0, 7))}<br>`
    + `dev-skills ${escape(devSkills.slice(0, 7))}`;
};

export const dashboard = (setup: DashboardSetup) => {
  const { token, port } = setup;
  const jobs: Job[] = [];
  const now = setup.now ?? Date.now;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];

  const launch = (argv: string[]) => {
    const job: Job = { argv, output: '', steps: [] };
    const close = () => {
      const last = job.steps.at(-1);
      if (last && last.ended === undefined) last.ended = now();
    };
    jobs.unshift(job);
    jobs.splice(20);
    setup.spawn(argv, (chunk) => {
      const lines = (job.output.slice(job.output.lastIndexOf('\n') + 1) + chunk).split('\n').slice(0, -1);
      job.output += chunk;
      for (const line of lines.filter((candidate) => candidate.startsWith(stepPrefix))) {
        close();
        job.steps.push({ name: line.slice(stepPrefix.length), started: now() });
      }
    }, (code) => {
      close();
      job.exit = code;
    });
  };

  const row = (worker: Worker, sessions: string[]) => {
    const running = !['finished', 'published'].includes(worker.state);
    const buttons = Object.entries(actions).filter(([, action]) => action.running === running).map(([name, action]) =>
      `<form method="post" action="/action"><input type="hidden" name="token" value="${token}">`
      + `<input type="hidden" name="change" value="${escape(worker.id)}"><input type="hidden" name="action" value="${name}">`
      + (action.branch ? '<input name="branch" placeholder="branch (main if empty)" size="18">' : '')
      + `<button>${name}</button></form>`).join('');
    const links = sessions.map((session) =>
      `<a href="/transcript?change=${encodeURIComponent(worker.id)}&amp;session=${encodeURIComponent(session)}">`
      + `${escape(session.split('/').at(-1) ?? session)}</a>`).join('<br>');
    return `<tr><td><b>${escape(worker.id)}</b><br><small>from ${escape(worker.base.slice(0, 7))}</small></td>`
      + `<td>${escape(worker.state)}${worker.oldImage ? '<br><small>old image: refresh moves it</small>' : ''}</td><td>${escape(worker.age ?? '')}</td><td>${shortTools(worker)}`
      + `${worker.toolHistory.length > 1 ? `<br><small>refreshed ${worker.toolHistory.length - 1}×</small>` : ''}</td>`
      + `<td>${links || '<small>none yet</small>'}</td><td>${buttons}</td></tr>`;
  };

  const steps = (job: Job) => {
    if (job.steps.length === 0) return '';
    const items = job.steps.map((step, index) => {
      const failed = index === job.steps.length - 1 && job.exit !== undefined && job.exit !== 0;
      const mark = step.ended === undefined ? '⏳' : failed ? '✗' : '✓';
      const seconds = Math.round(((step.ended ?? now()) - step.started) / 1000);
      return `<li>${mark} ${escape(step.name)} <small>${seconds}s</small></li>`;
    });
    return `<ol class="steps">${items.join('')}</ol>`;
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
    const busy = jobs.some((job) => job.exit === undefined);
    const jobList = jobs.map((job) => `<details${job.exit === undefined ? ' open' : ''}><summary>harness `
      + `${escape(job.argv.join(' '))}: ${job.exit === undefined ? 'running' : job.exit === 0 ? 'done' : `failed (${job.exit})`}`
      + `</summary>${steps(job)}<pre>${escape(job.output)}</pre></details>`).join('');
    return page(200, `<!DOCTYPE html><html><head><meta charset="utf-8"><title>harness</title>
${busy ? '<meta http-equiv="refresh" content="5">' : ''}
<style>body{font:14px system-ui;margin:2em}table{border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:.5em;
text-align:left;vertical-align:top}form{display:inline-block;margin:0 .3em .3em 0}pre{background:#f4f4f4;padding:.5em;
white-space:pre-wrap}.steps{list-style:none;padding:0}</style></head><body>
<h1>harness</h1><p>${(await setup.gateway()).map(escape).join('<br>')}</p>
<table><tr><th>change</th><th>state</th><th>age</th><th>tools</th><th>transcripts</th><th>actions</th></tr>
${workers.map((worker) => row(worker, sessions(worker.id))).join('\n')}</table>
${workers.length === 0 ? '<p>No changes yet: harness start in a checkout.</p>' : ''}
<h2>actions run</h2>${jobList || '<p>none yet</p>'}</body></html>`);
  };

  return {
    jobs,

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
      if (request.method === 'POST' && url.pathname === '/action') {
        const origin = request.headers.origin;
        if (origin !== undefined && !hosts.map((host) => `http://${host}`).includes(origin)) return page(403, 'cross-site request');
        const form = new URLSearchParams(request.body);
        if (!same(form.get('token') ?? undefined, token)) return page(403, 'missing token');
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
