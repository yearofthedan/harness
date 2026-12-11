import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const script = join(import.meta.dirname, 'harness-setup');

const machine = () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-setup-'));
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\necho "$*" >> "${dir}/calls"\n`);
  chmodSync(join(dir, 'docker'), 0o755);
  writeFileSync(join(dir, 'calls'), '');
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, HARNESS_HOME: join(dir, 'home'), HARNESS_BIN: join(dir, 'bin') };
  const run = spawnSync('/bin/sh', [script], { encoding: 'utf8', env });
  return { ...run, dir, calls: readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean) };
};

describe('harness-setup', () => {
  it('builds both images, starts an empty client list and links h', () => {
    const { status, dir, calls } = machine();
    assert.equal(status, 0);
    assert.match(calls[0] ?? '', /-t harness-worker/);
    assert.match(calls[1] ?? '', /-t harness-proxy/);
    assert.equal(readFileSync(join(dir, 'home/gateway/clients.json'), 'utf8'), '{}\n');
    assert.match(readlinkSync(join(dir, 'bin/harness')), /harness\/launcher\/harness$/);
  });
});
