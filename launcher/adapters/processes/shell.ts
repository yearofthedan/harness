import { spawnSync } from 'node:child_process';
import type { Commands, Run } from '../../ports/process.ts';

export const run: Run = (command, args, options = {}) => {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.input,
    stdio: options.terminal ? 'inherit' : ['pipe', 'pipe', options.quiet ? 'ignore' : 'inherit'],
    maxBuffer: 2 ** 31,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`);
  return result.stdout ?? Buffer.alloc(0);
};

export const commandsOf = (run: Run): Commands => ({ run, read: (command, args, options) => run(command, args, options).toString('utf8').trim() });

export const commands = commandsOf(run);
