import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Activity = {
  file: string;
  argv: string[];
  pid: number;
  started: number;
  lines: { at: number; text: string }[];
  exit?: number;
};

const keep = 30;

export const activityDir = (home: string) => join(home, 'activity');

export const record = (home: string, argv: string[], now: () => number = Date.now) => {
  const dir = activityDir(home);
  mkdirSync(dir, { recursive: true });
  const started = now();
  const file = join(dir, `${String(started).padStart(15, '0')}-${process.pid}.json`);
  const activity: Activity = { file, argv, pid: process.pid, started, lines: [] };
  const save = () => {
    const { file: _file, ...rest } = activity;
    writeFileSync(`${file}.next`, JSON.stringify(rest));
    renameSync(`${file}.next`, file);
  };
  save();
  for (const old of readdirSync(dir).filter((name) => name.endsWith('.json')).sort().slice(0, -keep)) {
    rmSync(join(dir, old), { force: true });
  }
  return {
    say(text: string) {
      activity.lines.push({ at: now(), text });
      save();
    },
    done(code: number) {
      if (activity.exit !== undefined) return;
      activity.exit = code;
      save();
    },
  };
};

export const activities = (home: string): Activity[] => {
  const dir = activityDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.json')).sort().reverse().flatMap((name) => {
    try {
      return [{ file: join(dir, name), ...JSON.parse(readFileSync(join(dir, name), 'utf8')) }];
    } catch {
      return [];
    }
  });
};
