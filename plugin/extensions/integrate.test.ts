import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import integrate, { answerLine, deliveredList, type Extension, type Folders, newAnswers, sendRequest } from './integrate.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', `change ${file}`);
};

// A mirror with one commit on main, a worker checkout cloned from it, and request folders with a fresh heartbeat.
const worker = () => {
  const root = mkdtempSync(join(tmpdir(), 'integrate-'));
  const seed = join(root, 'seed');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  commit(seed, 'a.txt', 'a\n');
  const mirror = join(root, 'mirror.git');
  git(root, 'clone', '-q', '--bare', seed, mirror);
  const work = join(root, 'work');
  git(root, 'clone', '-q', mirror, work);
  git(work, 'config', 'user.name', 't');
  git(work, 'config', 'user.email', 't@t');
  const folders: Folders = { outbox: join(root, 'out'), inbox: join(root, 'in') };
  mkdirSync(folders.outbox);
  mkdirSync(folders.inbox);
  writeFileSync(join(folders.inbox, 'watching'), 'now\n');
  const moveMain = (file: string, text: string) => {
    commit(seed, file, text);
    git(seed, 'push', '-q', mirror, 'main');
  };
  return { root, mirror, work, folders, moveMain };
};

describe('sending a request', () => {
  it('rebases onto origin/main and writes the commits origin/main lacks as a bundle beside the request', () => {
    const { mirror, work, folders, moveMain } = worker();
    commit(work, 'b.txt', 'b\n');
    moveMain('c.txt', 'c\n');
    assert.deepEqual(sendRequest(work, folders, false, Date.now()), { sent: true, n: 1, commits: 1 });
    assert.equal(git(work, 'rev-parse', 'HEAD~1'), git(mirror, 'rev-parse', 'main'));
    assert.deepEqual(JSON.parse(readFileSync(join(folders.outbox, '1.json'), 'utf8')), { done: false });
    git(mirror, 'bundle', 'verify', '--quiet', join(folders.outbox, '1.bundle'));
    assert.equal(git(work, 'bundle', 'list-heads', join(folders.outbox, '1.bundle'), 'HEAD').split(' ')[0], git(work, 'rev-parse', 'HEAD'));
    assert.deepEqual(readdirSync(folders.outbox).sort(), ['1.bundle', '1.json']);
  });

  it('numbers each request after every one sent or answered', () => {
    const { work, folders } = worker();
    writeFileSync(join(folders.inbox, '4.json'), '{"result":"shipped"}\n');
    commit(work, 'b.txt', 'b\n');
    assert.deepEqual(sendRequest(work, folders, false, Date.now()), { sent: true, n: 5, commits: 1 });
  });

  it('sends a done request with no bundle when nothing is left to ship', () => {
    const { work, folders } = worker();
    assert.deepEqual(sendRequest(work, folders, true, Date.now()), { sent: true, n: 1, commits: 0 });
    assert.deepEqual(readdirSync(folders.outbox), ['1.json']);
    assert.deepEqual(JSON.parse(readFileSync(join(folders.outbox, '1.json'), 'utf8')), { done: true });
  });

  it('sends nothing when the branch has nothing origin/main lacks', () => {
    const { work, folders } = worker();
    const sent = sendRequest(work, folders, false, Date.now());
    assert.equal(sent.sent, false);
    assert.match(sent.sent ? '' : sent.text, /^Nothing to ship/);
    assert.deepEqual(readdirSync(folders.outbox), []);
  });

  it('refuses a working tree with uncommitted changes or untracked files', () => {
    const { work, folders } = worker();
    commit(work, 'b.txt', 'b\n');
    writeFileSync(join(work, 'loose.txt'), 'x\n');
    const sent = sendRequest(work, folders, false, Date.now());
    assert.match(sent.sent ? '' : sent.text, /uncommitted changes or untracked files/);
    assert.deepEqual(readdirSync(folders.outbox), []);
  });

  it('hands a conflict back to the agent without sending', () => {
    const { work, folders, moveMain } = worker();
    commit(work, 'a.txt', 'worker\n');
    moveMain('a.txt', 'main\n');
    const sent = sendRequest(work, folders, false, Date.now());
    assert.match(sent.sent ? '' : sent.text, /stopped on a conflict/);
    assert.deepEqual(readdirSync(folders.outbox), []);
  });

  it('sends nothing when no watcher has written its heartbeat lately', () => {
    const { work, folders } = worker();
    commit(work, 'b.txt', 'b\n');
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(folders.inbox, 'watching'), old, old);
    const sent = sendRequest(work, folders, false, Date.now());
    assert.match(sent.sent ? '' : sent.text, /No watcher is answering/);
    const done = sendRequest(work, folders, true, Date.now());
    assert.match(done.sent ? '' : done.text, /Tell the builder the change is ready to ship/);
    assert.deepEqual(readdirSync(folders.outbox), []);
  });

  it('refuses outside a harness worker', () => {
    const { root, work, folders } = worker();
    const sent = sendRequest(work, { ...folders, outbox: join(root, 'missing') }, false, Date.now());
    assert.match(sent.sent ? '' : sent.text, /not in a harness worker/);
  });
});

describe('an answer', () => {
  const inbox = '/harness/in';

  it('tells the agent where the output of a failed or stuck attempt is', () => {
    assert.match(answerLine(3, { result: 'failed', reason: 'the check failed' }, inbox) ?? '', /^Integrate request 3 failed: the check failed\. .*\/harness\/in\/3\.log/);
    assert.match(answerLine(3, { result: 'stuck', reason: 'a conflict' }, inbox) ?? '', /stuck: a conflict\. .*wait for them/);
  });

  it('names the shipped commit', () => {
    assert.equal(answerLine(2, { result: 'shipped', commit: 'e81f03a0000' }, inbox), 'Integrate request 2 shipped as e81f03a.');
  });

  it('says nothing of a request another one carried', () => {
    assert.equal(answerLine(2, { result: 'carried', by: 3 }, inbox), undefined);
  });

  it('is new until the delivered list names it', () => {
    const root = mkdtempSync(join(tmpdir(), 'integrate-'));
    for (const n of [2, 1, 10]) writeFileSync(join(root, `${n}.json`), '{}\n');
    writeFileSync(join(root, '3.json.tmp'), '{}\n');
    const delivered = deliveredList(join(root, 'agent', 'delivered.json'));
    assert.deepEqual(newAnswers(root, delivered.read()), [1, 2, 10]);
    delivered.add(2);
    delivered.add(2);
    assert.deepEqual(delivered.read(), [2]);
    assert.deepEqual(newAnswers(root, delivered.read()), [1, 10]);
  });
});

describe('the extension', () => {
  type Tool = Parameters<Extension['registerTool']>[0];
  type Sent = { content: string; deliverAs: string };

  const load = (folders: Folders) => {
    process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), 'integrate-agent-'));
    const handlers: Record<string, (event: unknown, context: { cwd: string }) => void> = {};
    const messages: Sent[] = [];
    let tool: Tool | undefined;
    const schema = (definition: unknown) => ({ definition, describe: (text: string) => text });
    const pi = {
      arktype: schema,
      registerTool: (given: Tool) => {
        tool = given;
      },
      sendMessage: (message: { content: string }, options: { deliverAs: string }) => messages.push({ content: message.content, deliverAs: options.deliverAs }),
      on: (event: string, handler: (event: unknown, context: { cwd: string }) => void) => {
        handlers[event] = handler;
      },
    } as unknown as Extension;
    integrate(pi, { folders, pollMs: 20 });
    if (tool === undefined) throw new Error('integrate registered no tool');
    return { tool, handlers, messages };
  };

  const call = (tool: Tool, cwd: string, done?: boolean) => tool.execute('call', { done }, undefined, undefined, { cwd });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it('returns once a request is written', async () => {
    const { work, folders } = worker();
    commit(work, 'b.txt', 'b\n');
    const { tool } = load(folders);
    const result = await call(tool, work);
    assert.match(result.content[0]?.text ?? '', /^Integrate request 1 sent with 1 commit\. Carry on/);
  });

  it('waits for the answer to a done request, and does not deliver it again as a message', async () => {
    const { work, folders } = worker();
    commit(work, 'b.txt', 'b\n');
    const { tool, handlers, messages } = load(folders);
    handlers.session_start?.({}, { cwd: work });
    const result = call(tool, work, true);
    await settle();
    writeFileSync(join(folders.inbox, '1.json'), '{"result":"failed","reason":"the check failed"}\n');
    assert.match((await result).content[0]?.text ?? '', /^Integrate request 1 failed: the check failed/);
    await settle();
    handlers.session_shutdown?.({}, { cwd: work });
    assert.deepEqual(messages, []);
  });

  it('delivers each answer once: a failure as an aside at the agent\'s next step, any other answer at its next turn', async () => {
    const { work, folders } = worker();
    const { handlers, messages } = load(folders);
    handlers.session_start?.({}, { cwd: work });
    writeFileSync(join(folders.inbox, '1.json'), '{"result":"carried","by":2}\n');
    writeFileSync(join(folders.inbox, '2.json'), '{"result":"shipped","commit":"e81f03a0000"}\n');
    writeFileSync(join(folders.inbox, '3.json'), '{"result":"failed","reason":"the check failed"}\n');
    await settle();
    await settle();
    handlers.session_shutdown?.({}, { cwd: work });
    assert.deepEqual(messages.map((message) => message.deliverAs), ['nextTurn', 'aside']);
    assert.match(messages[0]?.content ?? '', /request 2 shipped/);
    assert.match(messages[1]?.content ?? '', /request 3 failed/);
    assert.equal(existsSync(join(process.env.PI_CODING_AGENT_DIR ?? '', 'integrate', 'delivered.json')), true);
  });
});
