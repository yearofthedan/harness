import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { autoShipRepos, setAutoShip } from './auto-ship.ts';

describe('autoShipRepos', () => {
  it('reads one repo per line, skipping blanks and comments', () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-auto-ship-'));
    writeFileSync(join(home, 'auto-ship'), '# trusted checks\nwarp\n\nsnippets  # its own harness\n');
    assert.deepEqual(autoShipRepos(home), ['warp', 'snippets']);
  });
});

describe('setAutoShip', () => {
  it('adds and removes a repo, keeping the other lines and comments', () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-auto-ship-'));
    writeFileSync(join(home, 'auto-ship'), '# trusted checks\nwarp\n');
    setAutoShip(home, 'snippets', true);
    setAutoShip(home, 'snippets', true);
    assert.equal(readFileSync(join(home, 'auto-ship'), 'utf8'), '# trusted checks\nwarp\nsnippets\n');
    setAutoShip(home, 'warp', false);
    assert.equal(readFileSync(join(home, 'auto-ship'), 'utf8'), '# trusted checks\nsnippets\n');
  });

  it('writes the file when there is none, and refuses a name that is not a repo', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'harness-auto-ship-')), 'home');
    setAutoShip(home, 'warp', true);
    assert.deepEqual(autoShipRepos(home), ['warp']);
    assert.throws(() => setAutoShip(home, '../etc', true), /not a repo name/);
  });
});
