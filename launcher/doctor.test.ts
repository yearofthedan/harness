import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { doctor, type Probes } from './doctor.ts';

const healthy = (): Probes => ({
  node: '26.15.0',
  docker: () => undefined,
  memory: () => 8 * 2 ** 30,
  missingImages: () => [],
  omp: () => '19.5.1',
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

  it('fails a container runtime with under 4 GiB of memory, and names the Colima fix', async () => {
    assert.deepEqual(await failures({ ...healthy(), memory: () => 1.9 * 2 ** 30 }), [
      'container runtime has 1.9 GiB of memory; workers need at least 4 GiB. '
        + 'With Colima: colima stop && colima start --runtime docker --memory 6',
    ]);
  });

  it('wants Node 26 for the launcher', async () => {
    assert.match((await failures({ ...healthy(), node: '24.1.0' }))[0] ?? '', /needs Node 26/);
  });
});
