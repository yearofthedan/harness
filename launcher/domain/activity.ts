export type Activity = {
  file: string;
  argv: string[];
  pid: number;
  started: number;
  lines: { at: number; text: string }[];
  exit?: number;
};
