import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { autoShipList } from './auto-ship.ts';

describe('autoShipList', () => {
  it('reads one repo per line, skipping blanks and comments', () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-auto-ship-'));
    writeFileSync(join(home, 'auto-ship'), '# trusted checks\nwarp\n\nsnippets  # its own harness\n');
    assert.deepEqual(autoShipList(home).repos(), ['warp', 'snippets']);
  });

  it('adds and removes a repo, keeping the other lines and comments', () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-auto-ship-'));
    writeFileSync(join(home, 'auto-ship'), '# trusted checks\nwarp\n');
    autoShipList(home).set('snippets', true);
    autoShipList(home).set('snippets', true);
    assert.equal(readFileSync(join(home, 'auto-ship'), 'utf8'), '# trusted checks\nwarp\nsnippets\n');
    autoShipList(home).set('warp', false);
    assert.equal(readFileSync(join(home, 'auto-ship'), 'utf8'), '# trusted checks\nsnippets\n');
  });

  it('writes the file when there is none, and refuses a name that is not a repo', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'harness-auto-ship-')), 'home');
    autoShipList(home).set('warp', true);
    assert.deepEqual(autoShipList(home).repos(), ['warp']);
    assert.throws(() => autoShipList(home).set('../etc', true), /not a repo name/);
  });
});
