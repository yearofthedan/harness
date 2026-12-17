import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { environmentOf, type DevcontainerRead } from './environment.ts';

const own = {
  name: 'working-title',
  build: { dockerfile: 'Dockerfile', context: '..' },
  forwardPorts: [4173],
  postCreateCommand: 'pnpm install --frozen-lockfile',
  configFilePath: {},
};

const merged = {
  name: 'working-title', build: own.build, forwardPorts: [4173], configFilePath: {}, init: false, privileged: false, mounts: [],
  onCreateCommands: [], postCreateCommands: ['pnpm install --frozen-lockfile'], postStartCommands: [], remoteEnv: {},
  containerEnv: {}, portsAttributes: {},
};

const read = (change: { own?: Record<string, unknown>; merged?: Record<string, unknown>; features?: Record<string, unknown>[] } = {}): DevcontainerRead => ({
  configuration: { ...own, ...change.own },
  featuresConfiguration: { featureSets: [{ features: change.features ?? [] }] },
  mergedConfiguration: { ...merged, ...change.merged },
});

describe('environmentOf', () => {
  it('takes the ports to forward and the commands to run after create', () => {
    assert.deepEqual(environmentOf('working-title', read()), { forwardPorts: [4173], postCreate: ['pnpm install --frozen-lockfile'] });
  });

  it('passes over what only an editor reads', () => {
    assert.doesNotThrow(() => environmentOf('wt', read({ own: { customizations: { vscode: {} }, portsAttributes: { 4173: {} } } })));
  });

  it('passes over what the base image declares, which the harness layer replaces', () => {
    assert.doesNotThrow(() => environmentOf('wt', read({ merged: { remoteUser: 'node', mounts: [{ source: 'v', target: '/v' }] } })));
  });

  it('names every run-time field the repo sets', () => {
    assert.throws(() => environmentOf('wt', read({ own: { runArgs: ['--net=host'], postStartCommand: 'x' } })),
      /^Error: wt's devcontainer\.json sets what the harness doesn't apply.*\n {2}runArgs\n {2}postStartCommand$/);
  });

  it('says a worker gets no environment variables from the repo', () => {
    assert.throws(() => environmentOf('wt', read({ own: { containerEnv: { GH_TOKEN: '${localEnv:GH_TOKEN}' } } })),
      /containerEnv: a worker's environment variables come from the harness alone, which never gives a worker a token/);
  });

  it('names the feature that adds a run-time field', () => {
    assert.throws(() => environmentOf('wt', read({ features: [{ id: 'docker', privileged: true, mounts: [{}], containerEnv: { A: '1' } }] })),
      /\n {2}mounts, privileged, from the feature docker: remove that feature$/);
  });

  it('takes the user the repo names', () => {
    assert.equal(environmentOf('wt', read({ own: { remoteUser: 'node' } })).user, 'node');
  });

  it('refuses a port it cannot forward', () => {
    assert.throws(() => environmentOf('wt', read({ merged: { forwardPorts: ['db:5432'] } })), /forwards "db:5432"/);
    assert.throws(() => environmentOf('wt', read({ merged: { forwardPorts: [60000] } })), /from 1 to 55535/);
  });

  it('accepts an argument list, and refuses named parallel commands', () => {
    assert.deepEqual(environmentOf('wt', read({ merged: { postCreateCommands: [['pnpm', 'install']] } })).postCreate, [['pnpm', 'install']]);
    assert.throws(() => environmentOf('wt', read({ merged: { postCreateCommands: [{ a: 'x', b: 'y' }] } })), /named parallel commands/);
  });
});
