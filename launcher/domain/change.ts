import { basename } from 'node:path';

const name = /^[a-z0-9][a-z0-9._-]*$/;

export type ChangeId = { repo: string; change: string };

export const parseChangeId = (id: string): ChangeId => {
  const [repo = '', change = '', ...rest] = id.split('/');
  if (!name.test(repo) || !name.test(change) || rest.length > 0) {
    throw new Error(`${id} is not a change: write <repo>/<change>, lowercase letters, digits, dots and dashes`);
  }
  return { repo, change };
};

const adjectives = ['amber', 'brave', 'calm', 'clever', 'eager', 'fuzzy', 'gentle', 'happy', 'hopeful', 'jolly',
  'keen', 'lively', 'lucky', 'mellow', 'nimble', 'plucky', 'quiet', 'rapid', 'sunny', 'swift', 'tidy', 'witty'];
const nouns = ['badger', 'comet', 'falcon', 'fern', 'gecko', 'heron', 'koala', 'lynx', 'maple', 'otter', 'panda',
  'pebble', 'puffin', 'quokka', 'raven', 'robin', 'tiger', 'unicorn', 'walrus', 'willow', 'wombat', 'yak'];

export const freeName = (taken: Set<string>, randomBelow: (count: number) => number): string => {
  const pick = (words: string[]) => words[randomBelow(words.length)];
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = `${pick(adjectives)}-${pick(nouns)}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('could not find a free change name; pass --name');
};

export type RepoSource = { repo: string; from?: string };

export const repoSource = (spec: string | undefined, originUrl: () => string): RepoSource => {
  if (spec) {
    const [owner, project, ...rest] = spec.split('/');
    if (project === undefined) return { repo: spec };
    if (rest.length > 0 || !owner || !project) throw new Error(`${spec} is not a repo: write <repo> or <owner>/<repo>`);
    return { repo: project.toLowerCase(), from: `https://github.com/${owner}/${project}.git` };
  }
  let url: string;
  try {
    url = originUrl();
  } catch {
    throw new Error('harness start needs a repo: run it inside a checkout with an origin remote, or name one: harness start <repo>');
  }
  return { repo: basename(url.replace(/\/+$/, ''), '.git').toLowerCase(), from: url };
};
