import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReachList } from '../../ports/reach.ts';

export const reachFiles = (home: string): ReachList => {
  const allowed = join(home, 'reach', 'hosts');
  const log = join(home, 'reach', 'log');
  const refusalFiles = (container: string) => ['.1', ''].map((full) => join(log, `${container}.refused.jsonl${full}`));
  return {
    folders() {
      for (const folder of [allowed, log]) mkdirSync(folder, { recursive: true });
      return { hosts: allowed, log };
    },
    hosts(container) {
      const dir = join(allowed, container);
      return existsSync(dir) ? readdirSync(dir).sort() : [];
    },
    allow(container, host) {
      mkdirSync(join(allowed, container), { recursive: true });
      writeFileSync(join(allowed, container, host), '');
    },
    disallow: (container, host) => rmSync(join(allowed, container, host), { force: true }),
    forget(container) {
      rmSync(join(allowed, container), { recursive: true, force: true });
      for (const file of refusalFiles(container)) rmSync(file, { force: true });
    },
    refusals: (container) => refusalFiles(container).map((file) => existsSync(file) ? readFileSync(file, 'utf8') : '').join(''),
  };
};
