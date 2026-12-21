export type Candidate = { main: string; commit: string } | { main: string; conflicts: string[] };

export type Git = {
  mirrorPath(repo: string): string;
  hasMirror(repo: string): boolean;
  fetchMirror(repo: string, from?: string): string;
  commitOf(mirror: string, rev: string): string;
  archive(mirror: string, rev: string): Buffer;
  cloneOnBranch(mirror: string, dir: string, branch: string, base: string): void;
  verifyBundle(mirror: string, bundle: string): void;
  bundleHead(mirror: string, bundle: string): string;
  rebaseOntoMain(mirror: string, bundle: string, dir: string): Candidate;
  bundleCandidate(dir: string, file: string): void;
  keepCandidate(mirror: string, bundle: string, change: string): void;
  pushed(mirror: string, commit: string, branch: string | undefined, lease: string): boolean;
  isBranchName(name: string): boolean;
};
