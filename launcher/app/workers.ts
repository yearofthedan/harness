import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type Ship, shipped, type Tools, workerState } from '../domain/run.ts';
import { requestOutput as outputIn, shipRequests, type ShipRequest } from '../adapters/files/requests.ts';
import { oomKilledNote, stoppedNote } from './wording.ts';
import { load } from './load.ts';
import { type Setup, scratch } from './setup.ts';
import { agentFiles, link } from './worker-container.ts';

export type Worker = {
  id: string; repo: string; state: string; stuck?: string; ships: Ship[]; requests: ShipRequest[]; age?: string; base: string;
  tools: Tools; toolHistory: Tools[]; oldImage: boolean; oomKilled: boolean; links: string[];
};

export const workers = (setup: Setup): Worker[] => {
  const { runtime, runs } = setup;
  const containers = new Map(runtime.list().map((container) => [container.change, container]));
  return runs.changes().sort((a, b) => `${a.repo}/${a.change}`.localeCompare(`${b.repo}/${b.change}`)).flatMap((changeId) => {
    const record = runs.read(changeId);
    if (record === undefined) return [];
    const { repo } = changeId;
    const id = `${repo}/${changeId.change}`;
    const container = containers.get(id);
    return {
      id, repo, state: workerState(record, container), stuck: record.stuck, ships: runs.ships(changeId),
      requests: shipRequests(runs.dir(changeId)), age: container?.age, base: record.base,
      tools: record.tools, toolHistory: record.toolHistory, oldImage: record.layer !== setup.layer,
      oomKilled: container?.oomKilled === true, links: (record.ports ?? []).map(link),
    };
  });
};

export const list = (setup: Setup): string[] =>
  workers(setup).map(({ id, state, stuck, ships, oldImage, oomKilled, links }) =>
    `${id}\t${state}${stuck ? `: ${stuck}` : ''}${state === 'stopped' ? ` (${stoppedNote})` : ''}`
    + `${oldImage ? ' (old image: harness refresh moves it)' : ''}${oomKilled ? ` (${oomKilledNote})` : ''}`
    + `\t${shipped(ships)}${links.map((found) => `\t${found}`).join('')}`);

export const requestOutput = (setup: Setup, id: string, n: number): string | undefined => outputIn(load(setup, id).dir, n);

const sessionTree = (setup: Setup, id: string): string => {
  const { runtime } = setup;
  const { container } = load(setup, id);
  const tree = scratch('sessions');
  const archive = runtime.state(container) === 'running' ? runtime.exec(container, ['sh', '-c', agentFiles]) : Buffer.alloc(0);
  if (archive.length > 0) setup.run('tar', ['-x', '-C', tree], { input: archive, quiet: true });
  return tree;
};

const sessionFiles = (setup: Setup, dir: string) =>
  setup.run('find', [dir, '-mindepth', '3', '-maxdepth', '3', '-name', '*.jsonl']).toString('utf8').split('\n').filter(Boolean);

export const sessions = (setup: Setup, id: string): string[] => {
  const dir = sessionTree(setup, id);
  try {
    return sessionFiles(setup, dir).map((file) => file.slice(dir.length + 1)).sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export const transcript = (setup: Setup, id: string, session: string): Buffer => {
  const dir = sessionTree(setup, id);
  try {
    if (!sessionFiles(setup, dir).includes(join(dir, session))) throw new Error(`${id} has no session ${session}`);
    const html = join(dir, 'transcript.html');
    setup.run('omp', ['--export', join(dir, session), html], { quiet: true });
    return readFileSync(html);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
