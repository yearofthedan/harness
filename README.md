# harness

Runs each agent change in its own disposable container. A worker holds a private checkout and one revocable model
token. Every other credential stays on the host, and the host pushes only a change it has verified on current `main`.

**Reader:** whoever sets up the harness on a Mac and drives changes through it.

## What runs where

| Part | Runs | Holds |
| --- | --- | --- |
| Worker, one per change | Container on the `harness` network, which has no route out | `/work` checkout, omp with dev-skills and Ponytail, its own gateway token |
| `harness-proxy` | Container on `harness` and the default network | Allowlist proxy to the npm registry on 8888, relay to the gateway on 4000 |
| `omp auth-broker` | Host | Provider accounts, OAuth refresh |
| `omp auth-gateway` | Host | Model calls on a worker's behalf, checked against `~/.harness/gateway/clients.json` |
| `harness` | Host | Mirrors, run records, exported changes, verifications; pushes with your own git login |

The worker image holds the toolchain: Node, git, pnpm, tmux and its [`tmux.conf`](image/worker/tmux.conf), and the
proxy settings ([`image/worker/Containerfile`](image/worker/Containerfile)). omp starts with
[`image/worker/omp/config.yml`](image/worker/omp/config.yml) as a `--config` overlay, which outranks a checkout's
`.omp/config.yml`. Worker tokens may call the models in [`gateway/models.json`](gateway/models.json).

What moves faster arrives when a worker starts:

- omp and Bun, at the versions [`tools.json`](tools.json) names (`latest`, or a pinned version), installed once per
  version pair into the `harness-tools` volume, which workers mount read-only;
- Ponytail and dev-skills at the refs `tools.json` names (`latest` is the default branch), from mirrors under
  `~/.harness/tools/`; each is registered as a local marketplace, so dev-skills installs as `dev-skills@snippets`;
- the repo's dependencies, from its lockfile, through the shared `harness-pnpm-store` volume.

`run.json` records the omp, Bun, Ponytail and dev-skills versions each worker used, in order.

`refresh` brings a running worker to the versions `tools.json` resolves to now. The checkout, its uncommitted edits and
the token stay. omp restarts on the worker's own session id (`--session-id`), so the conversation carries on; omp
migrates older session files forward. A turn in progress is cut off, so refresh between turns.

## Setup

The host needs Node 26, git, omp, and the docker CLI talking to a running container runtime. With Colima:

```sh
brew install colima docker
colima start --runtime docker
```

```sh
./do harness-setup                      # builds harness-worker and harness-proxy, links harness into ~/.local/bin
omp auth-broker serve &
OMP_AUTH_BROKER_URL=http://127.0.0.1:8765 \
  omp auth-gateway serve --bind 127.0.0.1:4000 --clients ~/.harness/gateway/clients.json &
```

`harness doctor` checks each part a worker depends on and names the fix for any that fails: Node, omp, the broker and
gateway on the host, docker and the images, the proxy, and, from a throwaway worker, that the registry and gateway are
reachable while other hosts are not.

The proxy reaches the gateway at `host.lima.internal`, Colima's name for the Mac. Set `HARNESS_GATEWAY_HOST` for
another runtime, such as `host.docker.internal`.

## A change, start to finish

```sh
harness start warp/fix-export-surface --from https://github.com/yearofthedan/warp.git   # --from only the first time
harness list
harness attach warp/fix-export-surface        # the worker's omp runs in tmux; detach with C-b d, scroll with the trackpad
harness refresh warp/fix-export-surface       # latest tools.json versions, then omp restarts on the same session
harness finish warp/fix-export-surface        # refuses uncommitted work; exports, then asks before retiring
harness verify warp/fix-export-surface        # fresh runner: rebase onto current main, then ./do check
harness publish warp/fix-export-surface       # pushes the verified commit to main; --branch pushes to a branch instead
```

`finish` writes `change.bundle`, `change.patch` and the agent's lessons and sessions to
`~/.harness/runs/<repo>/<change>/`. Retiring removes the worker's token from `clients.json`, which the gateway rereads
every 10 seconds. `verify` records its result under the `main` commit it ran on, so `publish` refuses once `main`
moves. A change that no longer rebases cleanly starts again from `main`.

## Tests

`node --test 'harness/launcher/*.test.ts'` runs the launcher against real git and a local stand-in for the container
runtime.
