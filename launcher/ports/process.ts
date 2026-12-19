export type RunOptions = { input?: Buffer | string; cwd?: string; env?: NodeJS.ProcessEnv; terminal?: boolean; quiet?: boolean };

export type Run = (command: string, args: string[], options?: RunOptions) => Buffer;

export type Read = (command: string, args: string[], options?: RunOptions) => string;

export type Commands = { run: Run; read: Read };

export type PidRecord = { recorded(): number | undefined; record(pid: number): void; forget(): void };
