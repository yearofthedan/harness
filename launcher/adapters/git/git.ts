import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Candidate, Git } from '../../ports/git.ts';
import type { Commands } from '../../ports/process.ts';

export const hostGit = ({ run, read }: Commands, home: string): Git => {
  const git = (args: string[], quiet = false) => read('git', args, { quiet });
  const mirrorPath = (repo: string) => join(home, 'mirrors', `${repo}.git`);

  return {
    mirrorPath,

    hasMirror: (repo) => existsSync(mirrorPath(repo)),

    fetchMirror(repo, from) {
      const path = mirrorPath(repo);
      if (existsSync(path)) git(['-C', path, 'fetch', '--quiet', '--prune', 'origin']);
      else if (from) git(['clone', '--quiet', '--mirror', from, path]);
      else throw new Error(`there is no mirror of ${repo} yet: pass --from <git url> on its first start`);
      return path;
    },

    commitOf: (mirror, rev) => git(['-C', mirror, 'rev-parse', '--verify', `${rev}^{commit}`]),

    archive: (mirror, rev) => run('git', ['-C', mirror, 'archive', '--format=tar', rev]),

    cloneOnBranch(mirror, dir, branch, base) {
      git(['clone', '--quiet', '--no-checkout', mirror, dir]);
      git(['-C', dir, 'switch', '--quiet', '-c', branch, base]);
      git(['-C', dir, 'remote', 'set-url', 'origin', '/mirror']);
    },

    verifyBundle(mirror, bundle) {
      git(['-C', mirror, 'bundle', 'verify', '--quiet', bundle]);
    },

    bundleHead: (mirror, bundle) => git(['-C', mirror, 'bundle', 'list-heads', bundle, 'HEAD']).split(' ')[0] ?? '',

    rebaseOntoMain(mirror, bundle, dir): Candidate {
      git(['clone', '--quiet', mirror, dir]);
      const main = git(['-C', dir, 'rev-parse', 'main']);
      git(['-C', dir, 'fetch', '--quiet', bundle, 'HEAD']);
      git(['-C', dir, 'switch', '--quiet', '-c', 'candidate', 'FETCH_HEAD']);
      try {
        git(['-C', dir, 'rebase', '--quiet', 'main'], true);
      } catch {
        const conflicts = git(['-C', dir, 'diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
        return { main, conflicts };
      }
      return { main, commit: git(['-C', dir, 'rev-parse', 'HEAD']) };
    },

    bundleCandidate(dir, file) {
      git(['-C', dir, 'bundle', 'create', '--quiet', file, 'main..candidate']);
    },

    keepCandidate(mirror, bundle, change) {
      git(['-C', mirror, 'fetch', '--quiet', bundle, `+candidate:refs/harness/${change}`]);
    },

    pushed(mirror, commit, branch, lease) {
      const url = git(['-C', mirror, 'config', 'remote.origin.url']);
      const args = branch === undefined
        ? [`${commit}:refs/heads/main`]
        : [`--force-with-lease=refs/heads/${branch}:${lease}`, `${commit}:refs/heads/${branch}`];
      try {
        git(['-C', mirror, 'push', '--quiet', url, ...args]);
        return true;
      } catch {
        return false;
      }
    },

    isBranchName(name) {
      try {
        git(['check-ref-format', '--branch', name], true);
        return true;
      } catch {
        return false;
      }
    },
  };
};
