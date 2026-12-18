import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// The `integrate` tool writes the ship requests that ../../README.md's "Shipping from the worker" describes.
// Answers reach the session as messages; only a `done` request waits for its own answer.

type Answer = { result?: string; reason?: string; commit?: string; by?: number };
type Text = { type: 'text'; text: string };
type ToolResult = { content: Text[]; details: Record<string, unknown> };
type Context = { cwd: string; agent?: { kind?: string } };
type Schema = (definition: string | Record<string, unknown>) => { describe(text: string): unknown };

export type Extension = {
  arktype: Schema;
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: unknown;
    execute(id: string, params: { done?: boolean }, signal: AbortSignal | undefined, onUpdate: unknown, context: Context): Promise<ToolResult>;
  }): void;
  sendMessage(message: { customType: string; content: string; display: boolean }, options: { deliverAs: 'aside' | 'nextTurn' }): void;
  on(event: 'session_start', handler: (event: unknown, context: Context) => void): void;
  on(event: 'session_shutdown', handler: () => void): void;
};

export type Folders = { outbox: string; inbox: string };

export const harnessFolders: Folders = { outbox: '/harness/out', inbox: '/harness/in' };

// The watcher rewrites its heartbeat every 10 seconds, so three missed beats mean it has stopped.
const watcherSilentAfterMs = 30_000;

const numbered = (folder: string, extension: string): number[] => existsSync(folder)
  ? readdirSync(folder).map((name) => new RegExp(`^(\\d+)\\.${extension}$`).exec(name)?.[1]).filter((n) => n !== undefined).map(Number)
  : [];

const git = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const writeThenRename = (path: string, write: (temporary: string) => void) => {
  write(`${path}.tmp`);
  renameSync(`${path}.tmp`, path);
};

export const watcherAnswering = (folders: Folders, now: number): boolean => {
  const heartbeat = join(folders.inbox, 'watching');
  return existsSync(heartbeat) && now - statSync(heartbeat).mtimeMs < watcherSilentAfterMs;
};

export type Sent = { sent: true; n: number; commits: number } | { sent: false; text: string };

// Rebases the checkout and writes the next numbered request. When it sends nothing, the result holds what the agent is told instead.
export const sendRequest = (cwd: string, folders: Folders, done: boolean, now: number): Sent => {
  if (!existsSync(folders.outbox)) {
    return { sent: false, text: `This checkout is not in a harness worker (${folders.outbox} is missing), so integrate cannot ship it.` };
  }
  if (git(cwd, ['status', '--porcelain']) !== '') {
    return { sent: false, text: 'The working tree has uncommitted changes or untracked files. Commit or remove them, then call integrate again.' };
  }
  if (!watcherAnswering(folders, now)) {
    return {
      sent: false,
      text: done
        ? 'No watcher is answering for this repo, so nothing was sent. Tell the builder the change is ready to ship from this branch with `harness ship`.'
        : 'No watcher is answering for this repo, so nothing was sent. Carry on: the builder ships this branch with `harness ship`.',
    };
  }
  git(cwd, ['fetch', '--quiet', 'origin']);
  try {
    git(cwd, ['rebase', '--quiet', 'origin/main']);
  } catch (error) {
    if (!existsSync(git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'rebase-merge']))) throw error;
    return {
      sent: false,
      text: 'Rebasing onto origin/main stopped on a conflict. Resolve it, run `git rebase --continue`, then the project\'s check, and call integrate again.',
    };
  }
  const commits = Number(git(cwd, ['rev-list', '--count', 'origin/main..HEAD']));
  if (commits === 0 && !done) return { sent: false, text: 'Nothing to ship: this branch has no commits that origin/main lacks.' };
  const n = Math.max(0, ...numbered(folders.outbox, 'json'), ...numbered(folders.outbox, 'bundle'), ...numbered(folders.inbox, 'json')) + 1;
  if (commits > 0) {
    writeThenRename(join(folders.outbox, `${n}.bundle`), (temporary) => {
      git(cwd, ['bundle', 'create', '--quiet', temporary, 'origin/main..HEAD']);
    });
  }
  writeThenRename(join(folders.outbox, `${n}.json`), (temporary) => writeFileSync(temporary, `${JSON.stringify({ done })}\n`));
  return { sent: true, n, commits };
};

// The line that tells the agent about an answer, or undefined for an answer it needs no word about, such as `carried`.
export const answerLine = (n: number, answer: Answer, inbox: string): string | undefined => {
  const log = join(inbox, `${n}.log`);
  switch (answer.result) {
    case 'shipped':
      return `Integrate request ${n} shipped as ${answer.commit?.slice(0, 7) ?? 'a new commit'}.`;
    case 'nothing':
      return `Integrate request ${n} had nothing new to ship.`;
    case 'failed':
      return `Integrate request ${n} failed: ${answer.reason ?? 'no reason given'}. What \`harness ship\` printed is in ${log}. `
        + 'Fix it in a new commit on this branch; the next request carries the fix.';
    case 'stuck':
      return `Integrate request ${n} left this worker stuck: ${answer.reason ?? 'no reason given'}. What \`harness ship\` printed is in ${log}. `
        + 'The builder has been told. Stop integrating and wait for them.';
    case 'done':
      return `Integrate request ${n} shipped the change, and the worker is ending.`;
    default:
      return undefined;
  }
};

const readAnswer = (inbox: string, n: number): Answer => JSON.parse(readFileSync(join(inbox, `${n}.json`), 'utf8')) as Answer;

// Answers in the inbox that the delivered list does not name yet, oldest first.
export const newAnswers = (inbox: string, delivered: number[]): number[] =>
  numbered(inbox, 'json').filter((n) => !delivered.includes(n)).sort((a, b) => a - b);

// Records which answers reached the session in a file in the agent directory, so an omp restart does not deliver them again.
export const deliveredList = (file: string) => ({
  read: (): number[] => existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as number[]) : [],
  add(n: number) {
    mkdirSync(dirname(file), { recursive: true });
    const list = this.read();
    if (!list.includes(n)) writeThenRename(file, (temporary) => writeFileSync(temporary, `${JSON.stringify([...list, n])}\n`));
  },
});

const waitForAnswer = async (inbox: string, n: number, signal: AbortSignal | undefined, pollMs: number): Promise<Answer | undefined> => {
  while (!existsSync(join(inbox, `${n}.json`))) {
    if (signal?.aborted) return undefined;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return readAnswer(inbox, n);
};

export type Options = { folders: Folders; pollMs: number };

export default function integrate(pi: Extension, { folders, pollMs }: Options = { folders: harnessFolders, pollMs: 2_000 }): void {
  const agentDirectory = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.omp', 'agent');
  const delivered = deliveredList(join(agentDirectory, 'integrate', 'delivered.json'));
  const waiting = new Set<number>();
  const text = (line: string, details: Record<string, unknown> = {}): ToolResult => ({ content: [{ type: 'text', text: line }], details });

  pi.registerTool({
    name: 'integrate',
    label: 'Integrate',
    description: 'Rebase this branch onto origin/main and ask the harness host to ship it. Without done, it returns once the request is written, '
      + 'and the answer arrives later as a message. With done, it waits for the answer, and the worker ends once the change ships.',
    parameters: pi.arktype({ 'done?': pi.arktype('boolean').describe('true once the change is finished: the worker ends after it ships') }),
    async execute(_id, params, signal, _onUpdate, context) {
      const done = params.done === true;
      const request = sendRequest(context.cwd, folders, done, Date.now());
      if (!request.sent) return text(request.text);
      if (!done) {
        return text(`Integrate request ${request.n} sent with ${request.commits} commit${request.commits === 1 ? '' : 's'}. Carry on with the next block; `
          + `the host's answer arrives as a message, and what \`harness ship\` prints goes to ${join(folders.inbox, `${request.n}.log`)}.`, { n: request.n });
      }
      waiting.add(request.n);
      const answer = await waitForAnswer(folders.inbox, request.n, signal, pollMs).finally(() => waiting.delete(request.n));
      if (answer === undefined) return text(`Stopped waiting for integrate request ${request.n}. Its answer arrives as a message.`, { n: request.n });
      delivered.add(request.n);
      return text(answerLine(request.n, answer, folders.inbox) ?? `Integrate request ${request.n}: ${answer.result ?? 'no result'}.`, { n: request.n });
    },
  });

  let poll: ReturnType<typeof setInterval> | undefined;
  pi.on('session_start', (_event, context) => {
    if (context.agent?.kind === 'sub' || !existsSync(folders.inbox)) return;
    poll = setInterval(() => {
      for (const n of newAnswers(folders.inbox, delivered.read()).filter((n) => !waiting.has(n))) {
        let answer: Answer;
        try {
          answer = readAnswer(folders.inbox, n);
        } catch {
          continue;
        }
        delivered.add(n);
        const line = answerLine(n, answer, folders.inbox);
        if (line === undefined) continue;
        const needsAction = answer.result === 'failed' || answer.result === 'stuck';
        pi.sendMessage({ customType: 'integrate-answer', content: line, display: true }, { deliverAs: needsAction ? 'aside' : 'nextTurn' });
      }
    }, pollMs);
    poll.unref();
  });
  pi.on('session_shutdown', () => clearInterval(poll));
}
