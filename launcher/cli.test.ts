import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

const harness = (...args: string[]) =>
  spawnSync(process.execPath, [join(import.meta.dirname, 'cli.ts'), ...args], { encoding: 'utf8' });

describe('cli', () => {
  it('prints its usage for --help, -h and help', () => {
    for (const ask of [['--help'], ['-h'], ['help']]) {
      const { status, stdout } = harness(...ask);
      assert.equal(status, 0);
      assert.match(stdout, /^usage: harness/);
    }
  });

  it('names an unknown option and prints its usage', () => {
    const { status, stderr } = harness('--bogus');
    assert.equal(status, 2);
    assert.match(stderr, /Unknown option '--bogus'/);
    assert.match(stderr, /usage: harness/);
    assert.doesNotMatch(stderr, /at parseArgs/);
  });

  it('prints its usage when given no command', () => {
    const { status, stderr } = harness();
    assert.equal(status, 2);
    assert.match(stderr, /usage: harness/);
  });
});

describe('harness settings', () => {
  let home: string;
  let file: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'harness settings-'));
    file = join(home, 'omp', 'config.yml');
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const settings = (env: NodeJS.ProcessEnv) =>
    spawnSync(process.execPath, [join(import.meta.dirname, 'cli.ts'), 'settings'], {
      encoding: 'utf8',
      env: { ...process.env, HARNESS_HOME: home, VISUAL: '', EDITOR: '', ...env },
    });
  const existing = (text: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  it('opens the file in an editor that takes arguments, and says how a change reaches workers', () => {
    existing('old\n');
    const { status, stdout } = settings({ EDITOR: "sed -i.bak -e 's/old/new/'" });
    assert.equal(status, 0);
    assert.equal(readFileSync(file, 'utf8'), 'new\n');
    assert.match(stdout, /saved.*harness refresh/);
  });

  it('prefers VISUAL, and says when nothing changed', () => {
    existing('old\n');
    const { status, stdout } = settings({ VISUAL: 'true', EDITOR: 'false' });
    assert.equal(status, 0);
    assert.match(stdout, /is unchanged/);
  });

  it('creates the file from the omp settings of the host before opening it', () => {
    const omp = join(home, 'omp-bin', 'omp');
    mkdirSync(dirname(omp));
    writeFileSync(omp, `#!/bin/sh\necho '{"modelRoles":{"value":{"default":"anthropic/some-model"}}}'\n`);
    chmodSync(omp, 0o755);
    const { status } = settings({ EDITOR: 'true', PATH: `${dirname(omp)}:${process.env.PATH}` });
    assert.equal(status, 0);
    assert.match(readFileSync(file, 'utf8'), /default: "anthropic\/some-model"/);
  });

  it('fails when the editor does', () => {
    existing('old\n');
    assert.equal(settings({ EDITOR: 'false' }).status, 1);
  });
});
