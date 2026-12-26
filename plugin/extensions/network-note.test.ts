import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import networkNote, { note } from './network-note.ts';

describe('networkNote', () => {
  it('adds the note after the prompt the agent already has', () => {
    let handler: ((event: { systemPrompt: string[] }) => { systemPrompt: string[] }) | undefined;
    networkNote({ on: (_event, registered) => { handler = registered; } });
    assert.deepEqual(handler?.({ systemPrompt: ['one', 'two'] }).systemPrompt, ['one', 'two', note]);
  });
});
