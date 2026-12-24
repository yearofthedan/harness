import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReachList } from '../../ports/reach.ts';

// One file a worker, named after its container, which the proxy reads through a mount of the folder as another user.
export const reachFiles = (home: string): ReachList => {
  const dir = join(home, 'reach');
  const folder = () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    return dir;
  };
  const file = (container: string) => join(dir, container);
  return {
    folder,
    hosts: (container) => existsSync(file(container)) ? readFileSync(file(container), 'utf8').split('\n').filter(Boolean) : [],
    set(container, hosts) {
      folder();
      if (hosts.length === 0) {
        rmSync(file(container), { force: true });
        return;
      }
      const next = join(dir, `.${container}.tmp`);
      writeFileSync(next, `${hosts.join('\n')}\n`);
      chmodSync(next, 0o644);
      renameSync(next, file(container));
    },
  };
};
