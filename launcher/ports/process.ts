export type Run = (
  command: string,
  args: string[],
  options?: { input?: Buffer | string; cwd?: string; env?: NodeJS.ProcessEnv; terminal?: boolean; quiet?: boolean },
) => Buffer;
