import type { ChangeId } from '../../domain/change.ts';
import type { Answer } from '../../domain/requests.ts';
import type { AutoShipList } from '../../ports/auto-ship.ts';
import type { RunStore } from '../../ports/runs.ts';

type Attempt = { done: Promise<number> };

type WatchSetup = {
  runs: RunStore;
  autoShip: AutoShipList;
  ship: (id: string, n: number, log: string) => Attempt;
  fetch: (repo: string) => void;
  notify: (text: string) => void;
  say: (line: string) => void;
  now?: () => number;
};

export const heartbeatSeconds = 10;
const fetchEveryMs = 60_000;
const retryUnansweredAfterMs = 60_000;

type WaitingRequest = { id: ChangeId; n: number; sentAt: number };

const carryToNewest = (runs: RunStore, id: ChangeId): WaitingRequest | undefined => {
  const [newest, ...older] = runs.requests(id).filter((request) => request.answer === undefined);
  if (newest === undefined) return undefined;
  for (const { n } of older) runs.answer(id, n, { result: 'carried', by: newest.n });
  return { id, n: newest.n, sentAt: newest.sent };
};

const sentFirst = (requests: (WaitingRequest | undefined)[]): WaitingRequest | undefined =>
  requests.filter((request) => request !== undefined).sort((a, b) => a.sentAt - b.sentAt)[0];

const answerOf = (runs: RunStore, id: ChangeId, n: number): Answer | undefined =>
  runs.requests(id).find((request) => request.n === n)?.answer;

const answerLine = (id: string, n: number, { result, commit, reason }: Answer) =>
  `${id} request ${n}: ${result}${commit ? ` ${commit.slice(0, 7)}` : ''}${reason ? `: ${reason}` : ''}`;

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

const watchedChanges = (runs: RunStore, repo: string, at: number): ChangeId[] => {
  const changes = runs.changes().filter((id) => id.repo === repo);
  for (const id of changes) runs.noteWatched(id, at);
  return changes;
};

const fetchMirror = ({ fetch, say }: WatchSetup, repo: string) => {
  try {
    fetch(repo);
  } catch (error) {
    say(`fetching the mirror of ${repo} failed: ${errorText(error)}`);
  }
};

const requestKey = ({ id, n }: WaitingRequest) => `${id.repo}/${id.change}#${n}`;

type Ended = 'answered' | 'unanswered';

const shipAndReport = ({ runs, ship, say, notify }: WatchSetup, { id: changeId, n }: WaitingRequest): Promise<Ended> => {
  const id = `${changeId.repo}/${changeId.change}`;
  say(`${id} request ${n}`);
  const log = runs.clearRequestLog(changeId, n);
  return ship(id, n, log).done.then(() => {
    const answer = answerOf(runs, changeId, n);
    const history = runs.exists(changeId) ? undefined : runs.history(changeId);
    if (answer === undefined && history !== undefined) {
      say(`${id} request ${n}: done; its worker is retired and its history is in ${history}`);
      return 'answered';
    }
    if (answer === undefined) {
      say(`${id} request ${n} ended without an answer; ship's output is in ${log}, and the watcher tries it again in a minute.`);
      return 'unanswered';
    }
    say(answerLine(id, n, answer));
    if (answer.result === 'stuck') notify(`${id} is stuck: ${answer.reason ?? ''}`);
    return 'answered';
  }, (error: unknown): Ended => {
    say(`${id} request ${n}: ${errorText(error)}`);
    return 'unanswered';
  });
};

// A request that ended without an answer waits a minute before its next try, so a ship that keeps failing to start
// doesn't rerun every 10-second pass.
const unansweredRetries = (now: () => number) => {
  const retryAt = new Map<string, number>();
  return {
    due: (key: string) => now() >= (retryAt.get(key) ?? 0),
    ended(key: string, ended: Ended) {
      if (ended === 'answered') retryAt.delete(key);
      else retryAt.set(key, now() + retryUnansweredAfterMs);
    },
  };
};

export const watcher = (setup: WatchSetup) => {
  const { runs } = setup;
  const now = setup.now ?? Date.now;
  const busy = new Map<string, Promise<void>>();
  const fetched = new Map<string, number>();
  const retries = unansweredRetries(now);
  const due = (request: WaitingRequest | undefined) =>
    request !== undefined && retries.due(requestKey(request)) ? request : undefined;

  const fetchWhenDue = (repo: string) => {
    if (now() - (fetched.get(repo) ?? 0) < fetchEveryMs) return;
    fetched.set(repo, now());
    fetchMirror(setup, repo);
  };

  const pass = () => {
    for (const repo of setup.autoShip.repos()) {
      const changes = watchedChanges(runs, repo, now());
      if (busy.has(repo)) continue;
      fetchWhenDue(repo);
      const next = sentFirst(changes.map((id) => due(carryToNewest(runs, id))));
      if (next === undefined) continue;
      busy.set(repo, shipAndReport(setup, next).then((ended) => retries.ended(requestKey(next), ended))
        .finally(() => busy.delete(repo)));
    }
  };

  return {
    pass,
    busy: () => [...busy.keys()],
    async stop() {
      await Promise.all(busy.values());
    },
  };
};
