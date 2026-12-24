import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sessionTail } from './session.ts';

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
      events: ['you: fix the load test', 'I will run the check.', '$ bash ./do check'],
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
