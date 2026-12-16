import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { environmentOf } from './environment.ts';

const own = {
  name: 'working-title',
  build: { dockerfile: 'Dockerfile', context: '..' },
  forwardPorts: [4173],
  postCreateCommand: 'pnpm install --frozen-lockfile',
};

const merged = (extra: Record<string, unknown> = {}) => ({
  name: 'working-title', build: own.build, forwardPorts: [4173], configFilePath: {}, init: false, privileged: false, mounts: [],
  onCreateCommands: [], postCreateCommands: ['pnpm install --frozen-lockfile'], postStartCommands: [], remoteEnv: {},
  containerEnv: {}, portsAttributes: {}, ...extra,
});

describe('environmentOf', () => {
  it('takes the ports to forward and the commands to run after create', () => {
    assert.deepEqual(environmentOf('working-title', own, merged()),
      { forwardPorts: [4173], postCreate: ['pnpm install --frozen-lockfile'] });
  });

  it('passes over what only an editor reads', () => {
    assert.doesNotThrow(() => environmentOf('wt', own, merged({ customizations: { vscode: {} }, portsAttributes: { 4173: {} } })));
  });

  it('refuses a run-time field the repo sets, naming it', () => {
    assert.throws(() => environmentOf('wt', { ...own, runArgs: ['--net=host'] }, merged({ runArgs: ['--net=host'] })),
      /^Error: wt's devcontainer\.json sets runArgs, which the harness doesn't apply/);
  });

  it('refuses a run-time field a feature adds, and says it came from a feature', () => {
    assert.throws(() => environmentOf('wt', own, merged({ mounts: [{ source: 'v', target: '/v' }] })),
      /one of the features in wt's devcontainer\.json sets mounts, .*; remove that feature$/);
  });

  it('names a lifecycle command as the file spells it', () => {
    assert.throws(() => environmentOf('wt', { ...own, postStartCommand: 'x' }, merged({ postStartCommands: ['x'] })),
      /wt's devcontainer\.json sets postStartCommand,/);
  });

  it('refuses a port it cannot forward', () => {
    assert.throws(() => environmentOf('wt', own, merged({ forwardPorts: ['db:5432'] })), /forwards "db:5432"/);
    assert.throws(() => environmentOf('wt', own, merged({ forwardPorts: [60000] })), /from 1 to 55535/);
  });

  it('accepts an argument list, and refuses named parallel commands', () => {
    assert.deepEqual(environmentOf('wt', own, merged({ postCreateCommands: [['pnpm', 'install']] })).postCreate, [['pnpm', 'install']]);
    assert.throws(() => environmentOf('wt', own, merged({ postCreateCommands: [{ a: 'x', b: 'y' }] })), /named parallel commands/);
  });
});
