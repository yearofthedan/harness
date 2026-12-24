import type { Worker } from './app/workers/harness.ts';
import { escape, hiddenToken } from './dashboard-shell.ts';

const form = (worker: Worker, token: string, action: 'allow' | 'disallow', field: string, button: string) =>
  `<form method="post" action="/action">${hiddenToken(token)}<input type="hidden" name="change" value="${escape(worker.id)}">`
  + `<input type="hidden" name="action" value="${action}">${field}${button}</form>`;

const hostForm = (worker: Worker, token: string, action: 'allow' | 'disallow', label: string, host: string) =>
  `<li>${form(worker, token, action, `<input type="hidden" name="host" value="${escape(host)}"><code>${escape(host)}</code>`,
    `<button aria-label="${label} ${escape(host)}">${label}</button>`)}</li>`;

const list = (items: string[]) => items.length === 0 ? '' : `<ul class="hosts">${items.join('')}</ul>`;

// What a worker can reach that others can't, and what the proxy refused it. omp itself tries hosts it can do without, so the refusals
// start folded.
export const reachBlock = (worker: Worker, token: string, autoShips: boolean): string => {
  const { id, hosts, refused } = worker;
  const allowed = hosts.length === 0 ? '' : `<div><small>also reaches ${hosts.map((host) => `<code>${escape(host)}</code>`).join(', ')}</small>`
    + `${autoShips ? '<br><small>⚠ auto-ship is on, so what it reads there can end up on main without you reading it</small>' : ''}</div>`;
  if (refused.length === 0) return allowed;
  return `${allowed}<details id="refused-${escape(id)}" class="refused"><summary><small>${refused.length} host${refused.length === 1 ? '' : 's'} refused`
    + `, last <code>${escape(refused[0] ?? '')}</code></small></summary>${list(refused.map((host) => hostForm(worker, token, 'allow', 'allow', host)))}</details>`;
};

export const reachMenu = (worker: Worker, token: string): string =>
  form(worker, token, 'allow', '<input name="host" required aria-label="host to allow" placeholder="api.example.com">', '<button>allow</button>')
  + list(worker.hosts.map((host) => hostForm(worker, token, 'disallow', 'remove', host)));
