import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChangeId } from '../../domain/change.ts';
import type { RunRecord, Ship } from '../../domain/run.ts';
import type { RunStore } from '../../ports/runs.ts';
import { acceptRequest, clearRequestLog, requestOutput, shipRequests, writeAnswer } from './requests.ts';
import { holdingShipLock } from './ship-lock.ts';

const folders = (dir: string): string[] => existsSync(dir)
  ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  : [];

export const runFiles = (home: string): RunStore => {
  const runs = join(home, 'runs');
  const dir = ({ repo, change }: ChangeId) => join(runs, repo, change);
  const recordFile = (id: ChangeId) => join(dir(id), 'run.json');
  const outbox = (id: ChangeId) => join(dir(id), 'out');
  const inbox = (id: ChangeId) => join(dir(id), 'in');
  const logFile = (id: ChangeId) => join(dir(id), 'log.jsonl');
  const headBundle = (id: ChangeId) => join(dir(id), 'head.bundle');
  const candidateBundle = (id: ChangeId) => join(dir(id), 'candidate.bundle');
  const named = ({ repo, change }: ChangeId) => `${repo}/${change}`;
  const shared = ({ repo, change }: ChangeId) => join(home, 'shared', repo, change);
  const historyDir = ({ repo, change }: ChangeId) => join(home, 'history', repo, change);

  return {
    changes: () => folders(runs).flatMap((repo) => folders(join(runs, repo)).map((change) => ({ repo, change })))
      .filter((id) => existsSync(recordFile(id))),

    exists: (id) => existsSync(dir(id)),

    read: (id) => existsSync(recordFile(id)) ? JSON.parse(readFileSync(recordFile(id), 'utf8')) as RunRecord : undefined,

    write(record) {
      writeFileSync(recordFile(record), `${JSON.stringify(record, null, 2)}\n`);
    },

    outbox,

    inbox,

    shared,

    hasRunFolders: (id) => [outbox(id), inbox(id), shared(id)].every((folder) => existsSync(folder)),

    makeRunFolders(id) {
      for (const folder of [outbox(id), inbox(id), shared(id)]) mkdirSync(folder, { recursive: true });
    },

    ships: (id) => existsSync(logFile(id))
      ? readFileSync(logFile(id), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Ship)
      : [],

    logShip(id, ship) {
      appendFileSync(logFile(id), `${JSON.stringify(ship)}\n`);
    },

    requests: (id) => shipRequests(dir(id)),

    requestOutput: (id, n) => requestOutput(dir(id), n),

    clearRequestLog: (id, n) => clearRequestLog(dir(id), n),

    noteWatched(id, at) {
      if (existsSync(inbox(id))) writeFileSync(join(inbox(id), 'watching'), `${new Date(at).toISOString()}\n`);
    },

    acceptRequest: (id, n) => acceptRequest(dir(id), named(id), n, headBundle(id)),

    answer(id, n, body) {
      writeAnswer(inbox(id), n, body);
    },

    headBundle,

    writeHeadBundle(id, bundle) {
      writeFileSync(headBundle(id), bundle);
    },

    candidateBundle,

    removeCandidateBundle(id) {
      rmSync(candidateBundle(id), { force: true });
    },

    holdingShipLock: (id, work) => holdingShipLock(dir(id), named(id), work),

    keepHistory(id, agent) {
      const history = historyDir(id);
      mkdirSync(history, { recursive: true });
      if (agent.length > 0) writeFileSync(join(history, 'agent.tar'), agent);
      if (existsSync(logFile(id))) copyFileSync(logFile(id), join(history, 'log.jsonl'));
      return history;
    },

    history: (id) => existsSync(historyDir(id)) ? historyDir(id) : undefined,

    remove(id) {
      rmSync(dir(id), { recursive: true, force: true });
    },
  };
};
