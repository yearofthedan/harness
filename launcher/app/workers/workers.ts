import { join } from 'node:path';
import type { ShipRequest } from '../../domain/requests.ts';
import { refusedHosts } from '../../domain/reach.ts';
import { type RecordedTools, type RunRecord, type Ship, shipped, workerState } from '../../domain/run.ts';
import { type SessionTail, sessionTail, turnOf } from '../../domain/session.ts';
import { oomKilledNote, stoppedNote } from '../wording.ts';
import { containerOf, load } from './load.ts';
import type { Setup } from './setup.ts';
import { agentFiles, link, settingsDigest } from './worker-container.ts';

export type Worker = {
  id: string; repo: string; state: string; stuck?: string; ships: Ship[]; requests: ShipRequest[]; age?: string; base: string;
  tools: RecordedTools; toolHistory: RecordedTools[]; oldImage: boolean; oldSettings: boolean; oomKilled: boolean; links: string[];
  hosts: string[]; refused: string[];
};

const hasOldSettings = (setup: Setup, { settings }: RunRecord) =>
  settings !== undefined && settings !== settingsDigest(setup.settings());

export const workers = (setup: Setup): Worker[] => {
  const { runtime, runs } = setup;
  const containers = new Map(runtime.list().map((container) => [container.change, container]));
  const proxyLog = runtime.proxyLog();
  return runs.changes().sort((a, b) => `${a.repo}/${a.change}`.localeCompare(`${b.repo}/${b.change}`)).flatMap((changeId) => {
    const record = runs.read(changeId);
    if (record === undefined) return [];
    const { repo } = changeId;
    const id = `${repo}/${changeId.change}`;
    const container = containers.get(id);
    const hosts = setup.reach.hosts(containerOf(changeId));
    return {
      id, repo, state: workerState(record, container), stuck: record.stuck, ships: runs.ships(changeId),
      requests: runs.requests(changeId), age: container?.age, base: record.base,
      tools: record.tools, toolHistory: record.toolHistory, oldImage: record.layer !== setup.layer,
      oldSettings: hasOldSettings(setup, record),
      oomKilled: container?.oomKilled === true, links: (record.ports ?? []).map(link),
      hosts, refused: refusedHosts(proxyLog, containerOf(changeId), hosts),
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

// Prints blocks parted by blank lines: omp's pane state and the session files, then the title line and latest messages of the
// session written last, then those of each subagent it has run in the last half hour.
const peekScript = `echo "omp $(tmux display-message -p -t omp '#{pane_dead} #{pane_title}' 2>/dev/null)"
cd "$HOME/.omp/agent" 2>/dev/null || exit 0
find sessions implement -mindepth 2 -maxdepth 2 -name '*.jsonl' 2>/dev/null
newest=$(ls -t sessions/*/*.jsonl 2>/dev/null | head -n 1)
[ -n "$newest" ] || exit 0
latest() { tail -c 400000 "$1" | grep -a '"type":"message"' | tail -n "$2"; }
echo
head -n 1 "$newest"
latest "$newest" 40
find "\${newest%.jsonl}" -maxdepth 1 -name '[!_]*.jsonl' -mmin -30 -exec ls -t {} + 2>/dev/null | head -n 5 | while IFS= read -r file; do
  printf '\\n{"type":"title","title":"%s"}\\n' "$(basename "$file" .jsonl)"
  latest "$file" 6
done`;

export const peek = (setup: Setup, id: string): Peek => {
  const { container } = load(setup, id);
  if (setup.runtime.state(container) !== 'running') return { files: [] };
  const [state = '', session = '', ...subagents] = setup.runtime.output(container, ['sh', '-c', peekScript]).split('\n\n');
  const [pane = '', ...files] = state.split('\n');
  return { files: files.sort(), tail: sessionTail(session, turnOf(pane.slice('omp '.length)), subagents) };
};

export const transcript = (setup: Setup, id: string, session: string): Buffer =>
  withSessionTree(setup, id, (dir) => {
    if (!sessionFiles(setup, dir).includes(join(dir, session))) throw new Error(`${id} has no session ${session}`);
    setup.run('omp', ['--export', join(dir, session), join(dir, 'transcript.html')], { quiet: true });
    return setup.scratch.readFrom(dir, 'transcript.html');
  });
