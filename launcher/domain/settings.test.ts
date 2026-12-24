import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { carried, modelRoles, yaml } from './settings.ts';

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

describe('model roles', () => {
  it('reads back the roles the harness wrote', () => {
    const roles = { default: 'anthropic/claude-sonnet-5-5:high', smol: 'openrouter/x' };
    assert.deepEqual(modelRoles(yaml({ theme: { dark: 'titanium' }, modelRoles: roles, task: { eager: true } })), roles);
  });

  it('reads hand-edited roles, with comments and either quote or none', () => {
    const text = "modelRoles: # mine\n  # the big one\n  default: anthropic/a:high # for now\n\n  smol: 'openrouter/b'\ntheme:\n  dark: x\n";
    assert.deepEqual(modelRoles(text), { default: 'anthropic/a:high', smol: 'openrouter/b' });
  });

  it('finds none in settings without them, and admits a form it cannot read', () => {
    assert.deepEqual(modelRoles('theme:\n  dark: x\n'), {});
    assert.equal(modelRoles('modelRoles: { default: anthropic/a }\n'), undefined);
    assert.equal(modelRoles('modelRoles:\n  default:\n    - anthropic/a\n'), undefined);
  });
});
