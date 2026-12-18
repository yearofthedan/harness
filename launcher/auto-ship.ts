import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const autoShipFile = (home: string) => join(home, 'auto-ship');

export const autoShipRepos = (home: string): string[] => {
  const file = autoShipFile(home);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').map((line) => line.replace(/#.*/, '').trim()).filter(Boolean);
};

const repoName = /^[a-z0-9][a-z0-9._-]*$/;

// The file is also edited by hand, so a switch keeps its other lines and comments as written.
export const setAutoShip = (home: string, repo: string, on: boolean) => {
  if (!repoName.test(repo)) throw new Error(`${repo} is not a repo name`);
  const file = autoShipFile(home);
  const lines = existsSync(file) ? readFileSync(file, 'utf8').replace(/\n$/, '').split('\n') : [];
  const listed = (line: string) => line.replace(/#.*/, '').trim() === repo;
  const kept = on ? lines : lines.filter((line) => !listed(line));
  const next = on && !lines.some(listed) ? [...kept.filter((line) => line !== ''), repo] : kept;
  mkdirSync(home, { recursive: true });
  writeFileSync(`${file}.tmp`, next.length > 0 ? `${next.join('\n')}\n` : '');
  renameSync(`${file}.tmp`, file);
};

export const shipping = (home: string) => {
  const repos = autoShipRepos(home);
  return repos.length > 0 ? `ships ${repos.join(', ')}` : `ships the repos ${autoShipFile(home)} lists, and it lists none`;
};
