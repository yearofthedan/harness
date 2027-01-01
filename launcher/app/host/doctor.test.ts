import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { doctor, type Probes } from './doctor.ts';

const healthy = (): Probes => ({
  node: '26.15.0',
  devcontainerCli: '@devcontainers/cli@0.93.0',
  identity: () => undefined,
  docker: () => undefined,
  missingImages: () => [],
  oomKilledWorkers: () => [],
  omp: () => '19.5.1',
  devcontainer: () => '0.93.0',
  broker: async () => ({ state: 'harness', pid: 501 }),
  gateway: () => 'running',
  clients: () => undefined,
  proxy: () => undefined,
  fromWorker: () => ({ registry: 200, gateway: 404, outside: 'ECONNRESET' }),
});

const failures = async (probes: Probes) => (await doctor(probes)).filter((line) => !line.ok).map((line) => line.text);

describe('doctor', () => {
  it('passes a machine where every part answers', async () => {
    assert.deepEqual(await failures(healthy()), []);
  });

  it('names the workers that lost a process for lack of memory', async () => {
    assert.deepEqual(await failures({ ...healthy(), oomKilledWorkers: () => ['repo/a', 'repo/b'] }),
      ['repo/a, repo/b: a process was killed for lack of memory; the worker reached its memory limit or the container runtime ran out, so check for processes the worker left running']);
  });

  it('fails when the devcontainer CLI does not run', async () => {
    assert.deepEqual(await failures({ ...healthy(), devcontainer: () => undefined }),
      ["npx could not run @devcontainers/cli@0.93.0, which builds each repo's environment; check that npx is on the PATH and this Mac reaches registry.npmjs.org"]);
  });

  it('fails when git on this machine has no identity for workers to commit as', async () => {
    assert.deepEqual(await failures({ ...healthy(), identity: () => 'no identity' }), ['no identity']);
  });

  it('sends a broker that is not running to harness gateway up', async () => {
    const found = await failures({ ...healthy(), broker: async () => ({ state: 'none' }) });
    assert.equal(found.length, 1);
    assert.match(found[0] ?? '', /Run: harness gateway up/);
  });

  it('names the process that holds the broker port when harness did not start it', async () => {
    assert.match((await failures({ ...healthy(), broker: async () => ({ state: 'other', pid: 69579 }) }))[0] ?? '',
      /held by pid 69579 that harness did not start/);
  });

  it('stops before the worker probe when the gateway container is not running', async () => {
    let probed = false;
    const found = await failures({ ...healthy(), gateway: () => 'restarting', fromWorker: () => {
      probed = true;
      return healthy().fromWorker();
    } });
    assert.deepEqual(found, ['gateway container restarting. Run: harness gateway up']);
    assert.equal(probed, false);
  });

  it('stops before the docker checks when docker is unusable', async () => {
    let probed = false;
    const lines = await doctor({ ...healthy(), docker: () => 'no docker', fromWorker: () => {
      probed = true;
      return healthy().fromWorker();
    } });
    assert.equal(lines.at(-1)?.text, 'no docker');
    assert.equal(probed, false);
  });

  it('sends missing images to harness gateway up', async () => {
    assert.deepEqual(await failures({ ...healthy(), missingImages: () => ['harness-proxy'] }),
      ['images not built: harness-proxy. Run: harness gateway up']);
  });

  it('fails when a worker cannot reach the registry or the gateway', async () => {
    const found = await failures({ ...healthy(), fromWorker: () => ({ registry: 'EAI_AGAIN', gateway: 'ECONNRESET', outside: 'x' }) });
    assert.equal(found.length, 2);
    assert.match(found[0] ?? '', /registry\.npmjs\.org unreachable .*EAI_AGAIN/);
    assert.match(found[1] ?? '', /gateway unreachable .*ECONNRESET/);
  });

  it('fails when a worker reaches a host outside the allowlist', async () => {
    assert.match((await failures({ ...healthy(), fromWorker: () => ({ registry: 200, gateway: 200, outside: 200 }) }))[0] ?? '',
      /allowlist is not holding/);
  });

  it('wants Node 26 for the launcher', async () => {
    assert.match((await failures({ ...healthy(), node: '24.1.0' }))[0] ?? '', /needs Node 26/);
  });
});
