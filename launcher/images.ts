import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export type Image = { name: string; ref: string; dir: string; containerfile: string };

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]).sort();

export const image = (root: string, name: 'worker' | 'proxy' | 'default'): Image => {
  const dir = join(root, 'harness', 'image', name);
  const hash = createHash('sha256');
  for (const file of files(dir)) hash.update(`${relative(dir, file)}\0`).update(readFileSync(file)).update('\0');
  return {
    name: `harness-${name}`, ref: `harness-${name}:${hash.digest('hex').slice(0, 12)}`, dir, containerfile: join(dir, 'Containerfile'),
  };
};
