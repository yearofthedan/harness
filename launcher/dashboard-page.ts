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
  + (branch ? '<input name="branch" aria-label="branch to ship to" placeholder="branch (main if empty)">' : '')
  + `<button class="${name}">${name}</button></form>`).join('');

const transcriptLinks = (worker: Worker, sessions: string[]) => sessions.map((session) =>
  `<a href="/transcript?change=${encodeURIComponent(worker.id)}&amp;session=${encodeURIComponent(session)}">`
  + `${escape(session.split('/').at(-1) ?? session)}</a>`).join('<br>');

const row = (worker: Worker, view: HomeView) => {
  const links = transcriptLinks(worker, view.sessions(worker.id));
  const opens = worker.links.map((url) => `<br><a href="${escape(url)}">${escape(url)}</a>`).join('');
  const refreshed = worker.toolHistory.length > 1 ? `<br><small>refreshed ${worker.toolHistory.length - 1}×</small>` : '';
  return `<tr><td><b>${escape(worker.id)}</b><br><small>from ${escape(worker.base.slice(0, 7))}</small>${opens}</td>`
    + `<td class="state ${escape(worker.state)}">${escape(worker.state)}${stateNotes(worker)}<br><small>${escape(shipped(worker.ships))}</small></td>`
    + `<td class="age">${escape(worker.age ?? '')}</td><td class="tools">${shortTools(worker)}${refreshed}</td>`
    + `<td class="requests">${requestsCell(worker, view.requestOutput)}</td><td>${links || '<small>none yet</small>'}</td>`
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
  const mark = state.startsWith('failed') ? 'failed' : state;
  return `<details class="run ${escape(mark)}"${state === 'running' ? ' open' : ''}><summary>${escape(when)} harness ${escape(activity.argv.join(' '))}: `
    + `${escape(state)}</summary>${steps(view, now)}${output ? `<pre>${escape(output)}</pre>` : ''}</details>`;
};

const busy = ({ runs, workers }: HomeView) => runs.some(({ state }) => state === 'running')
  || workers.some((worker) => worker.requests.some((asked) => asked.answer === undefined));

const style = `:root{color-scheme:light dark;--green:#66bb6a;--ink:#151414;--page:light-dark(#eee,#2a2929);
--text:light-dark(#151414,#eef2f1);--muted:light-dark(#595959,#b0b0b0);--line:light-dark(#bbb,#666);--control:light-dark(#757575,#999);
--link:light-dark(#2b792f,#8fd694);--bad:light-dark(#b3261e,#ff8a80);
--edge:clamp(1.25rem,3vw,4rem);--mono:ui-monospace,'SF Mono',Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--text);font:.9375rem/1.5 system-ui,sans-serif}
header{padding:1.75rem var(--edge) 3.25rem;background:var(--green);color:var(--ink);
clip-path:polygon(0 0,100% 0,100% calc(100% - 1.75rem),0 100%)}
main{padding:0 var(--edge) 3rem}
h1,h2{margin:0;font-weight:800;line-height:1;letter-spacing:-.03em}
h1{font-size:2.75rem}h2{margin:2.5rem 0 .75rem;font-size:1.5rem}
header p{margin:.75rem 0 0;font-weight:500}
a{color:var(--link);text-underline-offset:.15em}a:hover{text-decoration-thickness:.16em}
:focus-visible{outline:3px dashed currentColor;outline-offset:3px}
small{font-size:.8125rem;color:var(--muted)}code,pre{font-family:var(--mono);font-size:.8125rem}
.changes{overflow-x:auto}table{width:100%;border-collapse:collapse}
th,td{padding:.75rem 1.25rem .75rem 0;text-align:left;vertical-align:top}
th{padding-block:.5rem;font-size:.8125rem;color:var(--muted)}td{border-top:3px solid var(--line)}
td b{font-size:1.0625rem}.age,.tools{white-space:nowrap}.age,.tools{font-size:.8125rem;color:var(--muted)}
.state{min-width:14rem}.requests{min-width:14rem}.requests pre{padding:.5rem .75rem}
.state::before,.run summary::after{content:'';display:inline-block;width:.6em;height:.6em;border-radius:50%;background:var(--muted)}
.state::before{margin-right:.4em}.run summary::after{margin-left:.5em}
.state.running::before,.run.running summary::after{background:var(--green)}
.state.stuck::before,.run.failed summary::after{background:var(--bad)}
form{display:inline-block;margin:0 .4rem .4rem 0}td form{white-space:nowrap}
button,input{padding:.2rem .6rem;border:2px solid var(--control);border-radius:.2rem;background:none;color:inherit;font:inherit;font-size:.8125rem}
input{width:10.5rem;margin-right:.4rem}button{font-weight:600;cursor:pointer}button:hover{border-color:currentColor}
.ship{border-color:var(--green);background:var(--green);color:var(--ink)}.ship:focus-visible{outline-color:var(--text)}
.discard{color:var(--bad)}
summary{cursor:pointer}.run{padding:.5rem 0;border-top:1px solid var(--line)}
pre{margin:.5rem 0;padding:.75rem 1rem;border-left:5px solid var(--green);background:var(--ink);color:#eef2f1;
line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.steps{margin:.5rem 0;padding:0;list-style:none}`;

const head = (title: string) => '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${style}</style>`;

const changes = (view: HomeView) => view.workers.length === 0
  ? '<p>No changes yet: harness start in a checkout.</p>'
  : `<div class="changes"><table><tr><th>change</th><th>state</th><th>age</th><th>tools</th><th>requests</th><th>transcripts</th><th>actions</th></tr>
${view.workers.map((worker) => row(worker, view)).join('\n')}</table></div>`;

export const homePage = (view: HomeView) => `${head('harness')}
<meta http-equiv="refresh" content="${busy(view) ? 3 : 15}"></head><body>
<header><h1>harness</h1><p>${view.gateway.map(escape).join('<br>')}</p></header><main>
<h2>auto-ship</h2><p>${autoShipForms(view) || '<small>no repos yet</small>'}</p>
<h2>changes</h2>${changes(view)}
<h2>runs</h2><p><small>every harness command that changes something, from here or a terminal</small></p>
${view.runs.map((entry) => runEntry(entry, view.now)).join('') || '<p>none yet</p>'}</main></body></html>`;

export const requestPage = (id: string, n: number, output: string) =>
  `${head(`${id} #${n}`)}</head><body><header><h1>${escape(id)} #${n}</h1></header>`
  + `<main><p><a href="/">all changes</a></p><pre>${escape(output)}</pre></main></body></html>`;
