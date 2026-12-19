import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { image } from './images.ts';

const tree = (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), 'harness-images-'));
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, 'harness/image', path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
};

describe('image', () => {
  it('tags an image by the files it is built from', () => {
    const one = image(tree({ 'worker/Containerfile': 'FROM a', 'worker/bin/x': '1', 'proxy/Containerfile': 'FROM b' }), 'worker');
    assert.match(one.ref, /^harness-worker:[0-9a-f]{12}$/);
    assert.equal(image(tree({ 'worker/Containerfile': 'FROM a', 'worker/bin/x': '1', 'proxy/Containerfile': 'FROM c' }), 'worker').ref, one.ref);
    assert.notEqual(image(tree({ 'worker/Containerfile': 'FROM a', 'worker/bin/x': '2' }), 'worker').ref, one.ref);
    assert.notEqual(image(tree({ 'worker/Containerfile': 'FROM a', 'worker/bin/y': '1' }), 'worker').ref, one.ref);
  });
});
