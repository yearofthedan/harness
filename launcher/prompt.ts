import { readSync } from 'node:fs';

const stdin = 0;
const newline = 0x0a;

export const readLine = (fd: number): string => {
  const byte = Buffer.alloc(1);
  const bytes: number[] = [];
  while (readSync(fd, byte, 0, 1, null) === 1 && byte[0] !== newline) bytes.push(byte[0] ?? 0);
  return Buffer.from(bytes).toString('utf8');
};

export const confirm = (question: string, fd = stdin): boolean => {
  process.stdout.write(`${question} [y/N] `);
  return /^y(es)?$/i.test(readLine(fd).trim());
};
