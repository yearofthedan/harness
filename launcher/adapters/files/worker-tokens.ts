import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WorkerTokens } from '../../ports/worker-tokens.ts';

type Entry = { tokenSha256: string; models?: string[] };
type Entries = Record<string, Entry>;

const read = (file: string): Entries => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});

const write = (file: string, clients: Entries): void => {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.next`;
  writeFileSync(next, `${JSON.stringify(clients, null, 2)}\n`, { mode: 0o600 });
  renameSync(next, file);
};

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export const workerTokensFile = (file: string): WorkerTokens => ({
  admit(name, models) {
    const token = randomBytes(32).toString('base64url');
    write(file, { ...read(file), [name]: { tokenSha256: sha256(token), models } });
    return token;
  },

  revoke(name) {
    const { [name]: _gone, ...rest } = read(file);
    write(file, rest);
  },

  admitted: () => Object.keys(read(file)),
});
