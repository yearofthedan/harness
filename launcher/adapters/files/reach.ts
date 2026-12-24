import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReachList } from '../../ports/reach.ts';

// One file a worker, named after its container, which the proxy reads through a mount of the folder. Its log outlives the worker.
export const reachFiles = (home: string): ReachList => {
  const dir = join(home, 'reach', 'hosts');
  const log = join(home, 'reach', 'log');
  const folders = () => {
    for (const folder of [dir, log]) mkdirSync(folder, { recursive: true });
    return { hosts: dir, log };
  };
  const linesOf = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : '';
  const file = (container: string) => join(dir, container);
  return {
    folders,
    hosts: (container) => linesOf(file(container)).split('\n').filter(Boolean),
    refusals: (container) => linesOf(join(log, `${container}.refused.jsonl`)),
    set(container, hosts) {
      folders();
      if (hosts.length === 0) {
        rmSync(file(container), { force: true });
        return;
      }
      const next = join(dir, `.${container}.tmp`);
      writeFileSync(next, `${hosts.join('\n')}\n`);
      renameSync(next, file(container));
    },
  };
};
