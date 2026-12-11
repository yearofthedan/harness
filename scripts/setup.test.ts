import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const script = join(import.meta.dirname, 'harness-setup');

const machine = (docker: 'running' | 'stopped' | 'missing') => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-setup-'));
  const fail = docker === 'stopped' ? '[ "$1" = info ] && exit 1\n' : '';
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\n${fail}echo "$*" >> "${dir}/calls"\n`);
  chmodSync(join(dir, 'docker'), 0o755);
  writeFileSync(join(dir, 'calls'), '');
  const path = docker === 'missing' ? join(dir, 'empty') : `${dir}:${process.env.PATH}`;
  const env = { ...process.env, PATH: path, HARNESS_HOME: join(dir, 'home'), HARNESS_BIN: join(dir, 'bin') };
  const run = spawnSync('/bin/sh', [script], { encoding: 'utf8', env });
  return { ...run, dir, calls: readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean) };
};

describe('harness-setup', () => {
  it('builds both images, starts an empty client list and links harness', () => {
    const { status, dir, calls } = machine('running');
    assert.equal(status, 0);
    const builds = calls.filter((call) => call.startsWith('build'));
    assert.match(builds[0] ?? '', /-t harness-worker/);
    assert.match(builds[1] ?? '', /-t harness-proxy/);
    assert.equal(readFileSync(join(dir, 'home/gateway/clients.json'), 'utf8'), '{}\n');
    assert.match(readlinkSync(join(dir, 'bin/harness')), /harness\/launcher\/harness$/);
  });

  it('names the install when the docker CLI is missing', () => {
    const { status, stderr, dir } = machine('missing');
    assert.equal(status, 1);
    assert.match(stderr, /brew install docker/);
    assert.equal(existsSync(join(dir, 'bin/harness')), false);
  });

  it('says to start Colima when docker reaches no runtime', () => {
    const { status, stderr, calls } = machine('stopped');
    assert.equal(status, 1);
    assert.match(stderr, /colima start --runtime docker/);
    assert.deepEqual(calls, []);
  });
});
