import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sessionTail, turnOf } from './session.ts';

const at = '2026-12-24T03:41:40.910Z';
const title = JSON.stringify({ type: 'title', v: 1, title: 'Fix the load test', pad: '   ' });
const message = (content: Record<string, unknown>) => JSON.stringify({ type: 'message', id: 'a', timestamp: at, message: content });
const user = message({ role: 'user', content: [{ type: 'text', text: 'fix the load test' }] });
const running = message({ role: 'assistant', stopReason: 'toolUse', content: [
  { type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'I will run\nthe check.' },
  { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: './do check' } }] });
const result = message({ role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text: 'ok' }] });
const done = message({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'It passes.' }] });
const tail = (...lines: string[]) => sessionTail(lines.join('\n'));

describe('sessionTail', () => {
  it('shows what the agent said and the command it is running', () => {
    assert.deepEqual(tail(title, user, running), {
      title: 'Fix the load test', waiting: false, at: Date.parse(at),
      events: ['you: fix the load test', 'I will run the check.', '→ bash: ./do check'],
    });
  });

  it('is waiting once the agent ends its turn, and not while it reads a result or your message', () => {
    assert.equal(tail(user, running, result, done)?.waiting, true);
    assert.equal(tail(user, running, result)?.waiting, false);
    assert.equal(tail(done, user)?.waiting, false);
  });

  it('is waiting while the agent asks a question, or after its turn failed', () => {
    const asking = message({ role: 'assistant', content: [{ type: 'toolCall', name: 'ask', arguments: {} }] });
    const failed = message({ role: 'assistant', stopReason: 'error', errorMessage: 'overloaded', content: [] });
    assert.equal(tail(asking)?.waiting, true);
    assert.equal(tail(failed)?.waiting, true);
    assert.deepEqual(tail(failed)?.events, ['error: overloaded']);
  });

  const calling = (...called: Record<string, unknown>[]) =>
    message({ role: 'assistant', content: called.map((call) => ({ type: 'toolCall', arguments: {}, ...call })) });

  it('says what a call is for rather than how it is made', () => {
    assert.deepEqual(tail(calling(
      { name: 'bash', intent: 'Running the check', arguments: { command: 'cd /work; ./do check' } },
      { name: 'eval', arguments: { language: 'py', title: 'count tokens' } },
      { name: 'task', arguments: { tasks: [{ name: 'Block1', task: 'build it' }, { task: 'review it' }] } },
      { name: 'ask', intent: 'Asking', arguments: { html: '<form>\n<legend>Merge &amp; ship?</legend><label><input name="m" value="y"> Yes</label></form>' } },
    ))?.events, ['→ bash: Running the check', '→ eval: count tokens', '→ task: Block1, review it', '→ ask: Merge & ship? Yes']);
    assert.equal(tail(calling({ name: 'bash', arguments: { command: 'x'.repeat(300) } }))?.events[0]?.length, 90);
  });

  it('leaves out waits and todos, and says once when the agent is idle until something reports back', () => {
    const wait = calling({ name: 'wait' });
    const waited = tail(user, calling({ name: 'todo' }), wait, result, wait, result);
    assert.deepEqual(waited?.events, ['you: fix the load test', '… waiting for a subagent or background command']);
    assert.equal(waited?.waiting, false);
    assert.deepEqual(tail(user, wait, result, done)?.events, ['you: fix the load test', 'It passes.']);
  });

  const sub = (name: string, ...entries: string[]) => [JSON.stringify({ type: 'title', title: name }), ...entries].join('\n');
  const notice = message({ role: 'user', attribution: 'agent', content: [{ type: 'text', text: '<system-notice>' }] });

  it('trusts omp about whose turn it is over how the session looks', () => {
    assert.equal(sessionTail(done, 'working')?.waiting, false);
    assert.equal(sessionTail(running, 'yours')?.waiting, true);
    assert.deepEqual(sessionTail(done, 'working')?.events, ['It passes.', '… waiting for a subagent or background command']);
  });

  it('shows the latest step of each subagent at work once the agent idles', () => {
    const subagents = [sub('Block1', notice, running, result), sub('Block2', notice), sub('Done', notice, done),
      sub('Yielded', calling({ name: 'yield' }), result)];
    assert.deepEqual(sessionTail(done, 'working', subagents)?.events, ['It passes.', '… Block1 → bash: ./do check', '… Block2 starting']);
    assert.deepEqual(sessionTail(running, 'working', subagents)?.events, ['I will run the check.', '→ bash: ./do check']);
    assert.deepEqual(sessionTail(done, 'yours', subagents)?.events, ['It passes.']);
  });

  it('says when omp has exited, and leaves out messages omp wrote as you', () => {
    assert.deepEqual(sessionTail([notice, running].join('\n'), 'exited'),
      { waiting: true, at: Date.parse(at), events: ['I will run the check.', '→ bash: ./do check', 'omp has exited'] });
  });

  it('skips a line cut in half and entries it does not know, and keeps only the latest events', () => {
    const cut = tail('ge","message":{"role":"us', JSON.stringify({ type: 'model_usage' }), 'null', user, running, result, done, user, done);
    assert.equal(cut?.events.length, 4);
    assert.equal(cut?.events.at(-1), 'It passes.');
  });

  it('shortens a long message', () => {
    const [event = ''] = tail(message({ role: 'user', content: 'word '.repeat(200) }))?.events ?? [];
    assert.equal(event.length, 200);
    assert.ok(event.endsWith('…'));
  });

  it('finds nothing in a session without a message', () => {
    assert.equal(tail(title), undefined);
    assert.equal(sessionTail(''), undefined);
  });
});

describe('turnOf', () => {
  it('reads the state omp puts in its pane title, also where tmux cannot print its characters', () => {
    assert.equal(turnOf('0 π > Fix: it'), 'yours');
    assert.equal(turnOf('0 _ ! Fix it'), 'yours');
    assert.equal(turnOf('0 π ⣠ Fix > it'), 'working');
    assert.equal(turnOf('0 _ _ Fix it'), 'working');
    assert.equal(turnOf('0 π : Fix it'), 'working');
    assert.equal(turnOf('1 π ⣠ Fix it'), 'exited');
  });

  it('knows nothing from a title without a state', () => {
    for (const pane of ['', '0 ', '0 π: Fix it', '0 3f2a1b9c', '0 π']) assert.equal(turnOf(pane), undefined, pane);
  });
});
