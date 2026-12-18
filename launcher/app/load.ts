import { type ChangeId, parseChangeId } from '../domain/change.ts';
import type { RunRecord } from '../domain/run.ts';
import type { Setup } from './setup.ts';

export const containerOf = ({ repo, change }: ChangeId) => `harness-${repo}-${change}`;

export const resolve = (setup: Setup, id: string): ChangeId => {
  if (id === '') throw new Error('name a change: harness list shows them');
  if (id.includes('/')) return parseChangeId(id);
  const found = setup.runs.changes().filter(({ change }) => change === id);
  if (found.length === 1 && found[0]) return found[0];
  if (found.length > 1) throw new Error(`${id} names a change in ${found.map(({ repo }) => repo).join(' and ')}: write <repo>/${id}`);
  throw new Error(`no change called ${id}; harness list shows them`);
};

export const load = (setup: Setup, id: string) => {
  const changeId = resolve(setup, id);
  const record = setup.runs.read(changeId);
  if (record === undefined) throw new Error(`no change called ${id}; harness list shows them`);
  const save = (next: RunRecord) => setup.runs.write(next);
  return {
    record, save, changeId, dir: setup.runs.dir(changeId), container: containerOf(changeId), mirror: setup.git.mirrorPath(changeId.repo),
  };
};
