# harness

Runs each agent change in its own disposable container. A worker holds a private checkout and one revocable model
token. Every other credential stays on the host, and the host pushes only a change it has verified on current `main`.

**Reader:** whoever sets up the harness on a Mac and drives changes through it.

## What runs where

| Part | Runs | Holds |
| --- | --- | --- |
| Worker, one per change | Container on the `harness` network, which has no route out | `/work` checkout, omp with dev-skills and Ponytail, its own gateway token |
| `harness-proxy` | Container on `harness` and the default network | Allowlist proxy to the npm registry on 8888 |
| `harness-gateway` | Container on `harness` and the default network, running `omp auth-gateway` on 4000 | Model calls on a worker's behalf, checked against `~/.harness/gateway/clients.json`; the broker's token |
| `omp auth-broker` | Host, on 127.0.0.1:8765 | Provider accounts, OAuth refresh |
| `harness` | Host | Mirrors, run records, exported changes, verifications; pushes with your own git login |

The worker image holds the toolchain: Node, git, pnpm, tmux and its [`tmux.conf`](image/worker/tmux.conf), and the
proxy settings ([`image/worker/Containerfile`](image/worker/Containerfile)). omp starts with
[`image/worker/omp/config.yml`](image/worker/omp/config.yml) as a `--config` overlay, which outranks a checkout's
`.omp/config.yml`. Worker tokens may call the models in [`gateway/models.json`](gateway/models.json), and a
worker's omp sends each provider named there to the gateway, keeping the provider's own name, so the gateway can route
it.

A worker's omp settings are yours, in `~/.harness/omp/config.yml`. The first `start` creates it from the worker-safe
groups of your own omp settings, as [`omp-settings.json`](omp-settings.json) lists them, and the harness never writes it
again. Every worker gets that file as its omp config, under the overlay; `harness refresh <change>` gives a running
worker your edits. Every other host setting stays on the host, since a worker has no microphone, host paths or
credentials.

What moves faster arrives when a worker starts:

- omp and Bun, at the versions [`tools.json`](tools.json) names (`latest`, or a pinned version), installed once per
  version pair into the `harness-tools` volume, which workers mount read-only;
- Ponytail and dev-skills at the refs `tools.json` names (`latest` is the default branch), from mirrors under
  `~/.harness/tools/`; each is registered as a local marketplace, so dev-skills installs as `dev-skills@snippets`;
- the repo's dependencies, from its lockfile, through the shared `harness-pnpm-store` volume, with the pnpm version its
  `packageManager` names cached by Corepack in the shared `harness-corepack` volume, and pnpm's metadata cache, which
  records a lockfile already checked against its supply-chain policies, in the shared `harness-pnpm-cache` volume.

`run.json` records the omp, Bun, Ponytail and dev-skills versions each worker used, in order.

`refresh` brings a running worker to the versions `tools.json` resolves to now. The checkout, its uncommitted edits and
the token stay. omp restarts on the worker's own session id (`--session-id`), so the conversation carries on; omp
migrates older session files forward. When omp exits right after it starts, `start` and `refresh` print what it left in
its tmux pane, which stays open for `attach`. A turn in progress is cut off, so refresh between turns. A worker started on an
older worker image moves to the current one: its container is replaced, while its checkout volume and `~/.omp` (token,
sessions, lessons) come along.

## Setup

The host needs Node 26, git, omp, and the docker CLI talking to a running container runtime. With Colima:

```sh
brew install colima docker
colima start --runtime docker
```

```sh
./do harness-setup                      # once: links harness into ~/.local/bin, starts an empty client list
harness gateway up                      # builds the images, starts the broker on the host and the gateway container
```

## Staying current

Each image is tagged with a hash of the files it is built from, such as `harness-worker:3f2a9c1e0b7d`, so the
launcher knows which image its own code expects. `gateway up`, `start` and `dashboard` build an image that is missing
and replace a proxy or gateway container that runs an older image, or a gateway on another omp, and say what they did.
Running workers are left alone: `harness list` and the dashboard mark one on an older image, and `refresh` moves it.

`harness upgrade` pulls this checkout of snippets (fast-forward only) and then does the same catch-up.

The broker stays on the host because it holds your provider accounts, and its OAuth refreshes write to your own
`~/.omp`. `gateway up` starts it in the background, records its pid in `~/.harness/broker.pid` and logs to
`~/.harness/broker.log`; it refuses when another process already holds 127.0.0.1:8765, and names that process. The
gateway runs from the omp version [`tools.json`](tools.json) names, in a container workers reach as `harness-gateway`.
`harness gateway status` shows both, and `harness gateway down` removes the gateway and stops the broker, after it saves
any OAuth refresh in flight. `start` refuses while the gateway is down.

`harness doctor` checks each part a worker depends on and names the fix for any that fails: Node, omp, the broker on
the host, docker and the images, the proxy and gateway containers, and, from a throwaway worker, that the registry and
gateway are reachable while other hosts are not.

The gateway reaches the broker at `host.lima.internal`, Colima's name for the Mac's loopback. Set `HARNESS_HOST` for
another runtime, such as `host.docker.internal`.

## A change, start to finish

```sh
cd ~/code/warp && harness start         # worker warp/hopeful-otter: the repo from this checkout's origin, a generated name
harness list
harness attach hopeful-otter            # the worker's omp runs in tmux; detach with C-b d, scroll with the trackpad
harness refresh hopeful-otter           # latest tools.json versions, then omp restarts on the same session
harness finish hopeful-otter            # refuses uncommitted work; exports, then asks before retiring
harness verify hopeful-otter            # fresh runner: rebase onto current main, then ./do check
harness publish hopeful-otter           # pushes the verified commit to main
harness publish hopeful-otter --branch 274-fix-export-surface   # or to a branch of that name
harness ship hopeful-otter [--branch <name>]                    # finish, verify and publish in one go
harness discard hopeful-otter          # drops the change: worker, token and record; asks first if work would be lost
```

`ship` stops at the first step that fails. It exports the change without retiring the worker, and retires it only once
the check passes, so a failing check leaves the worker running for its agent to fix; ship it again after. It asks
nothing, so the separate commands are for when you want to look between steps.

`start` takes the repo from the checkout it runs in, and its `origin` is where the first start clones the mirror from.
Outside a checkout, name the repo: `harness start warp` for one already mirrored, `harness start yearofthedan/warp` to
clone it from GitHub, or `--from <git url>` for any other remote. `--name <change>` names the change; otherwise it gets
a generated name, since a worker often starts before anyone knows what it will change. Every other command takes the
change's name alone, or `<repo>/<change>` when two repos have a change of that name.

`publish` pushes to `main` unless `--branch` names a branch. A repo whose `main` takes changes only by pull request
refuses the push, and `publish` then says so; publish to a branch and open the pull request from it.

`finish` writes `change.bundle`, `change.patch` and the agent's lessons and sessions to
`~/.harness/runs/<repo>/<change>/`. Retiring removes the worker's token from `clients.json`, which the gateway rereads
every 10 seconds. `verify` records its result under the `main` commit it ran on, so `publish` refuses once `main`
moves. A change that no longer rebases cleanly starts again from `main`.

`discard` throws a change away at any stage. It asks first when the worker has commits that were never exported or
uncommitted changes, or when a finished change was never published; `--yes` skips the question.

## Dashboard

`harness dashboard` serves a page on `127.0.0.1:7777` (`--port` to change it) and prints its link. Each change shows
its state, how long its container has run, the omp, Bun, Ponytail and dev-skills versions it runs and how often it was
refreshed, a link to each omp session's transcript, and the actions its state allows: refresh, ship and finish while it
runs; verify, publish and ship once finished; discard at any stage. Discard from the page never drops work that would
be lost: it can't answer the question, so it keeps the change and says so. An action runs the same `harness` command, and its output appears on the
page.

A transcript is the session file copied out of the worker, or out of `agent.tar` once the worker has retired, and
rendered by the host's `omp --export`. The page loads the viewer's scripts from the web.

The link carries a token that the page trades for a cookie, and every action also posts the token. The server answers
only to `127.0.0.1` and `localhost` and refuses posts from another origin. `ship` and `publish` push with your git login,
so no other page in your browser can start them.

## Tests

`node --test 'harness/launcher/*.test.ts'` runs the launcher against real git and a local stand-in for the container
runtime.
