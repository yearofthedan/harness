import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { freeName, parseChangeId, repoSource } from './change.ts';

describe('repoSource', () => {
  const noOrigin = () => {
    throw new Error('no origin');
  };

  it('takes the repo, and where to clone it, from the checkout it runs in', () => {
    assert.deepEqual(repoSource(undefined, () => 'git@github.com:yearofthedan/Working-Title.git'),
      { repo: 'working-title', from: 'git@github.com:yearofthedan/Working-Title.git' });
  });

  it('clones <owner>/<repo> from GitHub', () => {
    assert.deepEqual(repoSource('yearofthedan/working-title', noOrigin),
      { repo: 'working-title', from: 'https://github.com/yearofthedan/working-title.git' });
  });

  it('takes a bare repo name as one it has mirrored', () => {
    assert.deepEqual(repoSource('warp', noOrigin), { repo: 'warp' });
  });

  it('asks for a repo outside a checkout', () => {
    assert.throws(() => repoSource(undefined, noOrigin), /inside a checkout with an origin remote, or name one/);
  });
});

describe('parseChangeId', () => {
  it('splits a change id into its repo and change', () => {
    assert.deepEqual(parseChangeId('warp/fix-export-surface'), { repo: 'warp', change: 'fix-export-surface' });
  });

  it('refuses an id that is not <repo>/<change>', () => {
    for (const id of ['warp', 'warp/a/b', 'Warp/x', '../x/y', 'warp/']) assert.throws(() => parseChangeId(id), /not a change/);
  });
});

describe('freeName', () => {
  it('names a change adjective-noun, skipping names already taken', () => {
    const draws = [0, 0, 0, 1];
    assert.equal(freeName(new Set(['amber-badger']), () => draws.shift() ?? 0), 'amber-comet');
  });

  it('asks for a name once every draw is taken', () => {
    assert.throws(() => freeName(new Set(['amber-badger']), () => 0), /pass --name/);
  });
});
