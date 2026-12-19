import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const confirmInChild = (input: string, { endInput }: { endInput: boolean }) => new Promise<string>((resolve, reject) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { confirm } from ${JSON.stringify(join(import.meta.dirname, 'prompt.ts'))}; console.log(confirm('Retire?'));`]);
  let output = '';
  const timer = setTimeout(() => {
    child.kill();
    reject(new Error(`no answer after the first line; output so far: ${output}`));
  }, 5000);
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.on('exit', () => {
    clearTimeout(timer);
    resolve(output);
  });
  child.stdin.write(input);
  if (endInput) child.stdin.end();
});

describe('confirm', () => {
  it('answers on the first line, while the input stays open', async () => {
    assert.equal(await confirmInChild('y\n', { endInput: false }), 'Retire? [y/N] true\n');
  });

  it('takes anything but y or yes as no', async () => {
    assert.equal(await confirmInChild('nope\n', { endInput: false }), 'Retire? [y/N] false\n');
  });

  it('takes input that ends before a newline as the answer', async () => {
    assert.equal(await confirmInChild('yes', { endInput: true }), 'Retire? [y/N] true\n');
  });
});
