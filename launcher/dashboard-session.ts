import type { Worker } from './app/workers/harness.ts';
import type { SessionTail } from './domain/session.ts';
import { escape } from './dashboard-shell.ts';

// An agent whose ship request is unanswered has ended its turn to wait for the host, not for you.
export const waitsForYou = (worker: Worker, tail: SessionTail | undefined): boolean =>
  worker.state === 'running' && tail?.waiting === true && worker.requests.every((asked) => asked.answer !== undefined);

const ago = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
};

export const sessionBlock = (id: string, tail: SessionTail | undefined, now: number): string => {
  if (tail === undefined) return '';
  const when = Number.isNaN(tail.at) ? '' : ` <small>${ago(now - tail.at)}</small>`;
  return `<details open id="session-${escape(id)}" class="session"><summary><b>${escape(tail.title ?? 'session')}</b>${when}</summary>`
    + `<pre>${tail.events.map(escape).join('\n')}</pre></details>`;
};
