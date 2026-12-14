import { spawnSync } from 'node:child_process';

export type Run = (
  command: string,
  args: string[],
  options?: { input?: Buffer | string; cwd?: string; env?: NodeJS.ProcessEnv; terminal?: boolean; quiet?: boolean },
) => Buffer;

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

export const text = (output: Buffer): string => output.toString('utf8').trim();
