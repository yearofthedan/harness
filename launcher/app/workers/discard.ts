import { alreadyShipped, type RunRecord } from '../../domain/run.ts';
import { load } from './load.ts';
import type { Setup } from './setup.ts';

const unsaved = (setup: Setup, record: RunRecord, container: string): string | undefined => {
  try {
    const dirty = setup.runtime.output(container, ['git', '-C', '/work', 'status', '--porcelain']);
    const head = setup.runtime.output(container, ['git', '-C', '/work', 'rev-parse', 'HEAD']);
    const lost = [!alreadyShipped(record, setup.runs.ships(record), head) && 'unshipped commits', dirty && 'uncommitted changes']
      .filter(Boolean);
    return lost.length > 0 ? `It has ${lost.join(' and ')}` : undefined;
  } catch {
    return 'Its worker can\'t be read, so it may hold unshipped commits';
  }
};

export const discard = (setup: Setup, id: string, options: { yes?: boolean } = {}) => {
  const { runtime } = setup;
  const { record, changeId, container } = load(setup, id);
  const risk = unsaved(setup, record, container);
  if (risk !== undefined && !options.yes && !setup.confirm(`Discard ${id}? ${risk}.`)) {
    setup.say(`${id} kept; harness discard ${id} --yes drops it anyway`);
    return;
  }
  setup.tokens.revoke(container);
  setup.reach.set(container, []);
  runtime.removeRelays(`${record.repo}/${record.change}`);
  if (runtime.state(container) !== undefined) runtime.remove(container);
  setup.runs.remove(changeId);
  setup.say(`${id} discarded`);
};
