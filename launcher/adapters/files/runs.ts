import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChangeId } from '../../domain/change.ts';
import type { RunRecord, Ship } from '../../domain/run.ts';
import type { RunStore } from '../../ports/runs.ts';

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

  return {
    changes: () => folders(runs).flatMap((repo) => folders(join(runs, repo)).map((change) => ({ repo, change })))
      .filter((id) => existsSync(recordFile(id))),

    exists: (id) => existsSync(dir(id)),

    read: (id) => existsSync(recordFile(id)) ? JSON.parse(readFileSync(recordFile(id), 'utf8')) as RunRecord : undefined,

    write(record) {
      writeFileSync(recordFile(record), `${JSON.stringify(record, null, 2)}\n`);
    },

    dir,

    outbox,

    inbox,

    hasOutbox: (id) => existsSync(outbox(id)),

    makeInboxAndOutbox(id) {
      mkdirSync(outbox(id), { recursive: true });
      mkdirSync(inbox(id), { recursive: true });
    },

    ships: (id) => existsSync(logFile(id))
      ? readFileSync(logFile(id), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Ship)
      : [],

    logShip(id, ship) {
      appendFileSync(logFile(id), `${JSON.stringify(ship)}\n`);
    },

    keepHistory(id, agent) {
      const history = join(home, 'history', id.repo, id.change);
      mkdirSync(history, { recursive: true });
      if (agent.length > 0) writeFileSync(join(history, 'agent.tar'), agent);
      if (existsSync(logFile(id))) copyFileSync(logFile(id), join(history, 'log.jsonl'));
      return history;
    },

    remove(id) {
      rmSync(dir(id), { recursive: true, force: true });
    },
  };
};
