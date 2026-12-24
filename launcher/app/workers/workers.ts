import { join } from 'node:path';
import type { ShipRequest } from '../../domain/requests.ts';
import { type RecordedTools, type RunRecord, type Ship, shipped, workerState } from '../../domain/run.ts';
import { type SessionTail, sessionTail } from '../../domain/session.ts';
import { oomKilledNote, stoppedNote } from '../wording.ts';
import { load } from './load.ts';
import type { Setup } from './setup.ts';
import { agentFiles, link, settingsDigest } from './worker-container.ts';

export type Worker = {
  id: string; repo: string; state: string; stuck?: string; ships: Ship[]; requests: ShipRequest[]; age?: string; base: string;
  tools: RecordedTools; toolHistory: RecordedTools[]; oldImage: boolean; oldSettings: boolean; oomKilled: boolean; links: string[];
};

const hasOldSettings = (setup: Setup, { settings }: RunRecord) =>
  settings !== undefined && settings !== settingsDigest(setup.settings());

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
      requests: runs.requests(changeId), age: container?.age, base: record.base,
      tools: record.tools, toolHistory: record.toolHistory, oldImage: record.layer !== setup.layer,
      oldSettings: hasOldSettings(setup, record),
      oomKilled: container?.oomKilled === true, links: (record.ports ?? []).map(link),
    };
  });
};

export const list = (setup: Setup): string[] =>
  workers(setup).map(({ id, state, stuck, ships, oldImage, oldSettings, oomKilled, links }) =>
    `${id}\t${state}${stuck ? `: ${stuck}` : ''}${state === 'stopped' ? ` (${stoppedNote})` : ''}`
    + `${oldImage ? ' (old image: harness refresh moves it)' : ''}${oldSettings ? ' (old settings: harness refresh applies yours)' : ''}${oomKilled ? ` (${oomKilledNote})` : ''}`
    + `\t${shipped(ships)}${links.map((found) => `\t${found}`).join('')}`);

export const requestOutput = (setup: Setup, id: string, n: number): string | undefined =>
  setup.runs.requestOutput(load(setup, id).changeId, n);

const withSessionTree = <T>(setup: Setup, id: string, work: (tree: string) => T): T => {
  const { runtime } = setup;
  const { container } = load(setup, id);
  return setup.scratch.within('sessions', (tree) => {
    const archive = runtime.state(container) === 'running' ? runtime.exec(container, ['sh', '-c', agentFiles]) : Buffer.alloc(0);
    if (archive.length > 0) setup.run('tar', ['-x', '-C', tree], { input: archive, quiet: true });
    return work(tree);
  });
};

const sessionFiles = (setup: Setup, dir: string) =>
  setup.run('find', [dir, '-mindepth', '3', '-maxdepth', '3', '-name', '*.jsonl']).toString('utf8').split('\n').filter(Boolean);

export type Peek = { files: string[]; tail?: SessionTail };

// Prints the session files, a blank line, then the title line and latest messages of the one written last.
const peekScript = `cd "$HOME/.omp/agent" 2>/dev/null || exit 0
find sessions implement -mindepth 2 -maxdepth 2 -name '*.jsonl' 2>/dev/null
newest=$(ls -t sessions/*/*.jsonl 2>/dev/null | head -n 1)
[ -n "$newest" ] || exit 0
echo
head -n 1 "$newest"
tail -c 400000 "$newest" | grep -a '"type":"message"' | tail -n 12`;

export const peek = (setup: Setup, id: string): Peek => {
  const { container } = load(setup, id);
  if (setup.runtime.state(container) !== 'running') return { files: [] };
  const [files = '', ...latest] = setup.runtime.output(container, ['sh', '-c', peekScript]).split('\n\n');
  return { files: files.split('\n').filter(Boolean).sort(), tail: sessionTail(latest.join('\n')) };
};

export const transcript = (setup: Setup, id: string, session: string): Buffer =>
  withSessionTree(setup, id, (dir) => {
    if (!sessionFiles(setup, dir).includes(join(dir, session))) throw new Error(`${id} has no session ${session}`);
    setup.run('omp', ['--export', join(dir, session), join(dir, 'transcript.html')], { quiet: true });
    return setup.scratch.readFrom(dir, 'transcript.html');
  });
