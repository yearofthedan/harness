import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

type Entry = { tokenSha256: string; models?: string[] };
type Clients = Record<string, Entry>;

const read = (file: string): Clients => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});

const write = (file: string, clients: Clients): void => {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.next`;
  writeFileSync(next, `${JSON.stringify(clients, null, 2)}\n`, { mode: 0o600 });
  renameSync(next, file);
};

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export const admit = (file: string, name: string, models: string[]): string => {
  const token = randomBytes(32).toString('base64url');
  write(file, { ...read(file), [name]: { tokenSha256: sha256(token), models } });
  return token;
};

export const revoke = (file: string, name: string): void => {
  const { [name]: _gone, ...rest } = read(file);
  write(file, rest);
};

export const admitted = (file: string): string[] => Object.keys(read(file));
