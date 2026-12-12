import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { doctor, type Probes } from './doctor.ts';

const healthy = (): Probes => ({
  node: '26.15.0',
  docker: () => undefined,
  missingImages: () => [],
  omp: () => '19.5.1',
  listening: async () => true,
  clients: () => undefined,
  proxy: () => undefined,
  fromWorker: () => ({ registry: 200, gateway: 404, outside: 'ECONNRESET' }),
});

const failures = async (probes: Probes) => (await doctor(probes)).filter((line) => !line.ok).map((line) => line.text);

describe('doctor', () => {
  it('passes a machine where every part answers', async () => {
    assert.deepEqual(await failures(healthy()), []);
  });

  it('names the command for a broker or gateway that is not listening', async () => {
    const found = await failures({ ...healthy(), listening: async (port) => port !== 8765 });
    assert.equal(found.length, 1);
    assert.match(found[0] ?? '', /Run: omp auth-broker serve/);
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

  it('sends missing images to harness-setup', async () => {
    assert.deepEqual(await failures({ ...healthy(), missingImages: () => ['harness-proxy'] }),
      ['images not built: harness-proxy. Run: ./do harness-setup']);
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
