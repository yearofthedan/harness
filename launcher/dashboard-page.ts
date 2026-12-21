import type { Activity } from './domain/activity.ts';
import { oomKilledNote, stepPrefix, stoppedNote } from './app/wording.ts';
import type { Worker } from './app/workers/harness.ts';
import { shipped } from './domain/run.ts';
import type { ShipRequest } from './domain/requests.ts';

export type RunView = { activity: Activity; state: string; output: string };

export type HomeView = {
  token: string;
  now: number;
  gateway: string[];
  workers: Worker[];
  sessions: (id: string) => string[];
  requestOutput: (id: string, n: number) => string | undefined;
  autoShip: { repo: string; on: boolean }[];
  runs: RunView[];
  actions: { name: string; branch: boolean }[];
};

const shownRequests = 5;

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const hiddenToken = (token: string) => `<input type="hidden" name="token" value="${token}">`;

const shortTools = (worker: Worker) => {
  const { omp, bun, ponytail, snippets, harness } = worker.tools;
  return `omp ${escape(omp)}<br>bun ${escape(bun)}<br>ponytail ${escape(ponytail.slice(0, 7))}<br>`
    + `snippets ${escape(snippets.slice(0, 7))}${harness === undefined ? '' : `<br>harness ${escape(harness.slice(0, 7))}`}`;
};

const requestLink = (worker: Worker, n: number, text: string) =>
  `<a href="/request?change=${encodeURIComponent(worker.id)}&amp;n=${n}">${escape(text)}</a>`;

const answerDetail = ({ commit, by, reason }: NonNullable<ShipRequest['answer']>) => {
  if (commit) return ` ${commit.slice(0, 7)}`;
  if (by !== undefined) return ` by #${by}`;
  return reason ? `: ${reason}` : '';
};

const shipRequest = (worker: Worker, asked: ShipRequest, output: string | undefined) => {
  const label = `#${asked.n}${asked.done ? ' (final)' : ''}`;
  if (asked.answer !== undefined) {
    return `${requestLink(worker, asked.n, label)} ${escape(asked.answer.result)}${escape(answerDetail(asked.answer))}`;
  }
  if (output === undefined) return `${escape(label)} waiting`;
  return `<details open><summary>${escape(label)} shipping</summary><pre>${escape(output)}</pre></details>`;
};

const requestsCell = (worker: Worker, requestOutput: HomeView['requestOutput']) => worker.requests.length === 0
  ? '<small>none yet</small>'
  : worker.requests.slice(0, shownRequests)
    .map((asked) => shipRequest(worker, asked, asked.answer === undefined ? requestOutput(worker.id, asked.n) : undefined)).join('<br>');

const stateNotes = (worker: Worker) => [
  worker.stuck === undefined ? ''
    : `<br><small>${escape(worker.stuck)}</small><br><small>inspect it with <code>harness attach ${escape(worker.id)}</code></small>`,
  worker.state === 'stopped' ? `<br><small>${stoppedNote}</small>` : '',
  worker.oldImage ? '<br><small>old image: refresh moves it</small>' : '',
  worker.oomKilled ? `<br><small>${oomKilledNote}</small>` : '',
].join('');

const actionForms = (worker: Worker, { token, actions }: HomeView) => actions.map(({ name, branch }) =>
  `<form method="post" action="/action">${hiddenToken(token)}`
  + `<input type="hidden" name="change" value="${escape(worker.id)}"><input type="hidden" name="action" value="${name}">`
  + (branch ? '<input name="branch" placeholder="branch (main if empty)" size="18">' : '')
  + `<button>${name}</button></form>`).join('');

const transcriptLinks = (worker: Worker, sessions: string[]) => sessions.map((session) =>
  `<a href="/transcript?change=${encodeURIComponent(worker.id)}&amp;session=${encodeURIComponent(session)}">`
  + `${escape(session.split('/').at(-1) ?? session)}</a>`).join('<br>');

const row = (worker: Worker, view: HomeView) => {
  const links = transcriptLinks(worker, view.sessions(worker.id));
  const opens = worker.links.map((url) => `<br><a href="${escape(url)}">${escape(url)}</a>`).join('');
  const refreshed = worker.toolHistory.length > 1 ? `<br><small>refreshed ${worker.toolHistory.length - 1}×</small>` : '';
  return `<tr><td><b>${escape(worker.id)}</b><br><small>from ${escape(worker.base.slice(0, 7))}</small>${opens}</td>`
    + `<td>${escape(worker.state)}${stateNotes(worker)}<br><small>${escape(shipped(worker.ships))}</small></td>`
    + `<td>${escape(worker.age ?? '')}</td><td>${shortTools(worker)}${refreshed}</td>`
    + `<td>${requestsCell(worker, view.requestOutput)}</td><td>${links || '<small>none yet</small>'}</td>`
    + `<td>${actionForms(worker, view)}</td></tr>`;
};

const autoShipForms = ({ autoShip, token }: HomeView) => autoShip.map(({ repo, on }) =>
  `<form method="post" action="/auto-ship">${hiddenToken(token)}<input type="hidden" name="repo" value="${escape(repo)}">`
  + `<input type="hidden" name="on" value="${on ? 0 : 1}">${escape(repo)}: ${on ? 'the watcher ships it' : 'you ship it by hand'} `
  + `<button>${on ? 'stop auto-ship' : 'auto-ship'}</button></form>`).join('<br>');

const stepMark = (ended: number | undefined, last: boolean, state: string) => {
  if (ended === undefined) return '⏳';
  return last && state !== 'done' ? '✗' : '✓';
};

export const plainLines = (activity: Activity) =>
  activity.lines.filter((line) => !line.text.startsWith(stepPrefix)).map((line) => line.text).join('\n');

const steps = ({ activity, state }: RunView, now: number) => {
  const stepLines = activity.lines.filter((line) => line.text.startsWith(stepPrefix));
  if (stepLines.length === 0) return '';
  const running = state === 'running';
  const end = running ? now : (activity.lines.at(-1)?.at ?? now);
  const items = stepLines.map((step, index) => {
    const last = index === stepLines.length - 1;
    const ended = last ? (running ? undefined : end) : stepLines[index + 1]?.at;
    const seconds = Math.round(((ended ?? end) - step.at) / 1000);
    return `<li>${stepMark(ended, last, state)} ${escape(step.text.slice(stepPrefix.length))} <small>${seconds}s</small></li>`;
  });
  return `<ol class="steps">${items.join('')}</ol>`;
};

const runEntry = (view: RunView, now: number) => {
  const { activity, state, output } = view;
  const when = new Date(activity.started).toLocaleTimeString();
  return `<details${state === 'running' ? ' open' : ''}><summary>${escape(when)} harness ${escape(activity.argv.join(' '))}: `
    + `${escape(state)}</summary>${steps(view, now)}${output ? `<pre>${escape(output)}</pre>` : ''}</details>`;
};

const busy = ({ runs, workers }: HomeView) => runs.some(({ state }) => state === 'running')
  || workers.some((worker) => worker.requests.some((asked) => asked.answer === undefined));

export const homePage = (view: HomeView) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>harness</title>
<meta http-equiv="refresh" content="${busy(view) ? 3 : 15}">
<style>body{font:14px system-ui;margin:2em}table{border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:.5em;
text-align:left;vertical-align:top}form{display:inline-block;margin:0 .3em .3em 0}pre{background:#f4f4f4;padding:.5em;
white-space:pre-wrap}.steps{list-style:none;padding:0}</style></head><body>
<h1>harness</h1><p>${view.gateway.map(escape).join('<br>')}</p>
<h2>auto-ship</h2><p>${autoShipForms(view) || '<small>no repos yet</small>'}</p>
<table><tr><th>change</th><th>state</th><th>age</th><th>tools</th><th>requests</th><th>transcripts</th><th>actions</th></tr>
${view.workers.map((worker) => row(worker, view)).join('\n')}</table>
${view.workers.length === 0 ? '<p>No changes yet: harness start in a checkout.</p>' : ''}
<h2>runs</h2><p><small>every harness command that changes something, from here or a terminal</small></p>
${view.runs.map((entry) => runEntry(entry, view.now)).join('') || '<p>none yet</p>'}</body></html>`;

export const requestPage = (id: string, n: number, output: string) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escape(id)} #${n}</title></head>`
  + `<body><pre>${escape(output)}</pre></body></html>`;
