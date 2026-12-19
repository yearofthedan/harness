import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { scratchFolders } from './scratch.ts';

describe('scratchFolders', () => {
  it('removes the folder once the work returns', () => {
    const folder = scratchFolders.within('test', (made) => made);
    assert.equal(existsSync(folder), false);
  });

  it('removes the folder when the work throws', () => {
    let folder = '';
    assert.throws(() => scratchFolders.within('test', (made) => {
      folder = made;
      throw new Error('stop');
    }), /stop/);
    assert.equal(existsSync(folder), false);
  });

  it('reads a file the work left in the folder', () => {
    const read = scratchFolders.within('test', (made) => {
      writeFileSync(join(made, 'out.txt'), 'made');
      return scratchFolders.readFrom(made, 'out.txt');
    });
    assert.equal(read.toString('utf8'), 'made');
  });
});
