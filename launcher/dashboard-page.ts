import { oomKilledNote, stoppedNote } from './app/wording.ts';
import type { Peek, Worker } from './app/workers/harness.ts';
import type { LessonInbox } from './domain/lessons.ts';
import { lessonsPanel } from './dashboard-lessons.ts';
import { type Reach, reachPanel } from './dashboard-reach.ts';
import { reachBlock, reachMenu } from './dashboard-hosts.ts';
import { runList, type RunView } from './dashboard-runs.ts';
import { sessionBlock, waitsForYou } from './dashboard-session.ts';
import { escape, head, hiddenToken, script } from './dashboard-shell.ts';
import { shipped } from './domain/run.ts';
import type { ShipRequest } from './domain/requests.ts';

export type HomeView = {
  token: string;
  now: number;
  gateway: string[];
  workers: Worker[];
  peek: (id: string) => Peek;
  requestOutput: (id: string, n: number) => string | undefined;
  autoShip: { repo: string; on: boolean }[];
  runs: RunView[];
  reach: Reach;
  lessons: LessonInbox[];
  actions: { name: string; branch: boolean }[];
};

const shownRequests = 5;
const shownLines = 8;

const shortTools = (worker: Worker) => {
  const { omp, bun, ponytail, snippets, harness } = worker.tools;
  const refreshes = worker.toolHistory.length - 1;
  return [`omp ${omp}`, `bun ${bun}`, `ponytail ${ponytail.slice(0, 7)}`, `snippets ${snippets.slice(0, 7)}`,
    ...(harness === undefined ? [] : [`harness ${harness.slice(0, 7)}`]),
    ...(refreshes > 0 ? [`refreshed ${refreshes}×`] : [])].map(escape).join(' · ');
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
  const latest = output.trimEnd().split('\n').slice(-shownLines).join('\n');
  return `${requestLink(worker, asked.n, label)} shipping<pre>${escape(latest)}</pre>`;
};

const currentRequests = ({ requests }: Worker) => {
  const open = requests.filter((asked) => asked.answer === undefined);
  return open.length > 0 ? open : requests.slice(0, 1);
};

const requestLines = (worker: Worker, requests: ShipRequest[], requestOutput: HomeView['requestOutput']) => requests
  .map((asked) => `<div>${shipRequest(worker, asked, asked.answer === undefined ? requestOutput(worker.id, asked.n) : undefined)}</div>`).join('');

const stateNotes = (worker: Worker) => [
  worker.stuck === undefined ? ''
    : `<br><small>${escape(worker.stuck)}</small><br><small>inspect it with <code>harness attach ${escape(worker.id)}</code></small>`,
  worker.state === 'stopped' ? `<br><small>${stoppedNote}</small>` : '',
  worker.oldImage ? '<br><small>old image: refresh moves it</small>' : '',
  worker.oldSettings ? '<br><small>old settings: refresh applies yours</small>' : '',
  worker.oomKilled ? `<br><small>${oomKilledNote}</small>` : '',
].join('');

const actionForm = (worker: Worker, token: string, name: string, field = '') =>
  `<form method="post" action="/action">${hiddenToken(token)}`
  + `<input type="hidden" name="change" value="${escape(worker.id)}"><input type="hidden" name="action" value="${name}">`
  + `${field}<button class="${name}">${name}</button></form>`;

const branchField = '<input name="branch" required aria-label="branch to ship to" placeholder="another branch">';

const transcriptLinks = (worker: Worker, sessions: string[]) => sessions.map((session) =>
  `<a href="/transcript?change=${encodeURIComponent(worker.id)}&amp;session=${encodeURIComponent(session)}">`
  + `${escape(session.split('/').at(-1) ?? session)}</a>`).join('<br>');

const menuPart = (title: string, content: string) => content && `<h4>${title}</h4>${content}`;

const menu = (worker: Worker, { token, actions, peek, requestOutput }: HomeView) => {
  const current = currentRequests(worker);
  const earlier = worker.requests.filter((asked) => !current.includes(asked)).slice(0, shownRequests);
  const age = worker.age === undefined ? '' : `up ${escape(worker.age)}, `;
  return `<details class="menu" name="menu"><summary aria-label="more about ${escape(worker.id)}">more</summary><div>`
    + actions.map(({ name, branch }) => actionForm(worker, token, name, branch ? branchField : '')).join('')
    + menuPart('hosts only this worker can reach', reachMenu(worker, token))
    + menuPart('open it in a terminal', `<code>harness attach ${escape(worker.id)}</code>`)
    + menuPart('transcripts', transcriptLinks(worker, peek(worker.id).files))
    + menuPart('earlier requests', requestLines(worker, earlier, requestOutput))
    + menuPart('built from', `<small>${age}from ${escape(worker.base.slice(0, 7))}<br>${shortTools(worker)}</small>`)
    + '</div></details>';
};

const card = (worker: Worker, view: HomeView) => {
  const opens = worker.links.map((url) => `<div><a href="${escape(url)}">${escape(url)}</a></div>`).join('');
  const ships = worker.ships.some((ship) => ship.result === 'shipped') ? `<div><small>${escape(shipped(worker.ships))}</small></div>` : '';
  const { tail } = view.peek(worker.id);
  const waiting = waitsForYou(worker, tail);
  return `<article class="${escape(worker.state)}${waiting ? ' waiting' : ''}"><h3>${escape(worker.id.slice(worker.repo.length + 1))}</h3>`
    + `<div class="actions">${worker.oldImage || worker.oldSettings ? actionForm(worker, view.token, 'refresh') : ''}`
    + `${actionForm(worker, view.token, 'ship')}${menu(worker, view)}</div>`
    + `<div class="state"><b>${escape(worker.state)}</b>${waiting ? ' <b class="yours">waiting for you</b>' : ''}${stateNotes(worker)}</div>`
    + `${sessionBlock(worker.id, tail, view.now)}${opens}${requestLines(worker, currentRequests(worker), view.requestOutput)}${reachBlock(worker, view.token, view.autoShip.some(({ repo, on }) => on && repo === worker.repo))}${ships}</article>`;
};

const autoShipForm = ({ repo, on }: HomeView['autoShip'][number], token: string) =>
  `<form method="post" action="/auto-ship">${hiddenToken(token)}<input type="hidden" name="repo" value="${escape(repo)}">`
  + `<input type="hidden" name="on" value="${on ? 0 : 1}">`
  + `<button class="switch" role="switch" aria-checked="${on}" aria-label="auto-ship ${escape(repo)}">auto-ship</button></form>`;

const stateOrder = ['stuck', 'running', 'stopped'];

const rank = (state: string) => stateOrder.includes(state) ? stateOrder.indexOf(state) : stateOrder.length;

const byAttention = (view: HomeView, workers: Worker[]) => {
  const waits = (worker: Worker) => Number(waitsForYou(worker, view.peek(worker.id).tail));
  return workers.toSorted((a, b) => rank(a.state) - rank(b.state) || waits(b) - waits(a));
};

const repoSection = (view: HomeView, listed: HomeView['autoShip'][number]) => {
  const workers = byAttention(view, view.workers.filter((worker) => worker.repo === listed.repo));
  return `<section><div class="repo"><h2>${escape(listed.repo)}</h2>${autoShipForm(listed, view.token)}`
    + `${workers.length === 0 ? '<small>no changes</small>' : ''}</div>`
    + `<div class="cards">${workers.map((worker) => card(worker, view)).join('')}</div></section>`;
};

const repoSections = (view: HomeView) => {
  const active = (repo: string) => view.workers.some((worker) => worker.repo === repo);
  return view.autoShip.toSorted((a, b) => Number(active(b.repo)) - Number(active(a.repo)))
    .map((listed) => repoSection(view, listed)).join('\n');
};

const headline = (view: HomeView) => {
  const { workers } = view;
  const states = [...new Set(byAttention(view, workers).map((worker) => worker.state))];
  const waiting = workers.filter((worker) => waitsForYou(worker, view.peek(worker.id).tail)).length;
  return [...states.map((state) => `${workers.filter((worker) => worker.state === state).length} ${state}`),
    ...(waiting > 0 ? [`${waiting} waiting for you`] : [])].join(', ') || 'no changes yet';
};

const busy = ({ runs, workers, peek }: HomeView) => runs.some(({ state }) => state === 'running')
  || workers.some((worker) => peek(worker.id).tail?.waiting === false)
  || workers.some((worker) => worker.requests.some((asked) => asked.answer === undefined));

export const homePage = (view: HomeView) => `${head('harness')}
<noscript><meta http-equiv="refresh" content="${busy(view) ? 3 : 15}"></noscript></head><body>
<header${view.workers.some((worker) => worker.state === 'stuck') ? ' class="alert"' : ''}><div><h1>harness</h1><p class="headline">${escape(headline(view))}</p></div>
<p class="parts">${view.gateway.map(escape).join('<br>')}</p></header><main class="board">
<div>${repoSections(view) || '<p>No changes yet: harness start in a checkout.</p>'}</div>
<aside><h2>lessons</h2>${lessonsPanel(view.lessons)}<h2>runs</h2>${runList(view.runs, view.now)}<h2>workers</h2>${reachPanel(view.reach)}</aside></main>${script(busy(view) ? 3 : 15)}</body></html>`;

export const requestPage = (id: string, n: number, output: string) =>
  `${head(`${id} #${n}`)}</head><body><header><h1>${escape(id)} #${n}</h1></header>`
  + `<main><p><a href="/">all changes</a></p><pre>${escape(output)}</pre></main></body></html>`;
