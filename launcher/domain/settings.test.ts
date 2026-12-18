import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { carried, yaml } from './settings.ts';

const listing = {
  modelRoles: { value: { default: 'anthropic/claude-sonnet-5-5:high', speech: 'local/phonon-31m', dictation: 'local/whisper-base' } },
  'theme.dark': { value: 'titanium' },
  'task.isolation.enabled': { value: true },
  'update.auto': { value: true },
  'auth.broker.token': { value: 'secret' },
  'stt.enabled': { value: true },
  setupVersion: { value: 3 },
};

describe('carried settings', () => {
  it('keeps only the carried groups, nested as config.yml holds them', () => {
    assert.deepEqual(carried(listing, { carry: ['modelRoles', 'theme', 'task'], drop: [] }), {
      modelRoles: listing.modelRoles.value,
      theme: { dark: 'titanium' },
      task: { isolation: { enabled: true } },
    });
  });

  it('drops named entries inside a carried group', () => {
    const { modelRoles } = carried(listing, { carry: ['modelRoles'], drop: ['modelRoles.speech', 'modelRoles.dictation'] });
    assert.deepEqual(modelRoles, { default: 'anthropic/claude-sonnet-5-5:high' });
  });

  it('carries nothing it was not told to, credentials included', () => {
    assert.deepEqual(carried(listing, { carry: [], drop: [] }), {});
  });

  it('writes them as YAML a person can edit', () => {
    assert.equal(yaml({ theme: { dark: 'titanium' }, task: { agentModelOverrides: { task: '@smol' } }, hideThinkingBlock: true }),
      'theme:\n  dark: "titanium"\ntask:\n  agentModelOverrides:\n    task: "@smol"\nhideThinkingBlock: true\n');
  });
});
