# harness

Runs each agent change in its own disposable container. A worker holds a private checkout and one revocable model
token. Every other credential stays on the host, and the host pushes only a change it has verified on current `main`.

**Reader:** whoever sets up the harness on a Mac and drives changes through it.

## What runs where

| Part | Runs | Holds |
| --- | --- | --- |
| Worker, one per change | Container on the `harness` network, which has no route out | `/work` checkout, its repo's mirror, read-only at `/mirror`, which is its `origin`, omp with the Ponytail and snippets plugins, its own gateway token |
| `harness-proxy` | Container on `harness` and the default network | Allowlist proxy to the npm registry on 8888 |
| `harness-<repo>-<change>-port-<port>`, one per forwarded port | Container on `harness` and the default network | Publishes the worker's port on the Mac's 127.0.0.1 |
| `harness-gateway` | Container on `harness` and the default network, running `omp auth-gateway` on 4000 | Model calls on a worker's behalf, checked against `~/.harness/gateway/clients.json`; the broker's token |
| `omp auth-broker` | Host, on 127.0.0.1:8765 | Provider accounts, OAuth refresh |
| `harness` | Host | Mirrors, run records, exported changes, verifications; pushes with your own git login |

Each worker image is the repo's own environment with the harness layer on top. The environment comes from the repo's
`.devcontainer/devcontainer.json` (see [A repo's environment](#a-repos-environment)) or, for a repo without one, from
[`image/default/`](image/default/devcontainer.json), which provides Node with pnpm. The layer adds git, tmux and its
[`tmux.conf`](image/worker/tmux.conf), a UTF-8 locale, the proxy settings and the harness's own scripts
([`image/worker/Containerfile`](image/worker/Containerfile)). omp starts with
[`image/worker/omp/config.yml`](image/worker/omp/config.yml) as a `--config` overlay, which outranks a checkout's
`.omp/config.yml`. Worker tokens may call the models in [`gateway/models.json`](gateway/models.json), and a worker's
omp routes each provider named there through the gateway under that provider's own name.

Your omp settings for workers live in `~/.harness/omp/config.yml`, and the file is yours to edit. The first `start`
creates it from the groups of your own omp settings that [`omp-settings.json`](omp-settings.json) lists, which are the
ones that work in a container; credentials, host paths and speech stay on the host. Every worker gets the file as its
omp config, under the overlay, and `harness refresh <change>` gives a running worker your edits.

A worker commits as you: `start` and `refresh` copy your host's git `user.name` and `user.email` into the worker
checkout's git config, and both refuse while either is unset.

These are installed when a worker starts, so they stay current without an image rebuild:

- omp and Bun, at the versions [`tools.json`](tools.json) names (`latest`, or a pinned version), installed once per
  version pair into the `harness-tools` volume, which workers mount read-only;
- Ponytail and the snippets repo at the refs `tools.json` names (`latest` is the default branch), from mirrors under
  `~/.harness/tools/`; each is registered as a local marketplace, and from snippets a worker installs
  `dev-skills@snippets` and `dev-mainline@snippets`;
- whatever the environment's `postCreateCommand` installs, such as the repo's dependencies. Three shared volumes keep a
  pnpm install fast: `harness-pnpm-store` holds the packages, `harness-corepack` the pnpm version the repo's
  `packageManager` names, and `harness-pnpm-cache` pnpm's metadata, which records a lockfile already checked against its
  supply-chain policies.

`run.json` records the omp, Bun, Ponytail and snippets versions each worker used, in order.

`refresh` first fetches the repo's mirror, so `git fetch origin` in the worker then sees `main` as of the refresh. It
builds the environment from `main` again and runs its `postCreateCommand`, then brings the worker to the versions
`tools.json` resolves to now. The checkout, its uncommitted edits and the token stay. omp restarts on the worker's own
session id (`--session-id`), so the conversation carries on, and omp migrates older session files forward. A turn in
progress is cut off, so refresh between turns. A worker whose image is no longer the current one, because the
environment on `main` or the harness layer changed, moves to the current one: its container is replaced, and its
checkout volume and `~/.omp` (token, sessions, lessons) come along.

When omp exits right after it starts, `start` and `refresh` print what it left in its tmux pane, which stays open for
`attach`.

## A repo's environment

A repo describes its environment in a standard `.devcontainer/devcontainer.json`, which VS Code, Codespaces and other
dev container tools read too. The harness builds it with the official devcontainer CLI, which `npx` runs at the version
[`launcher/environment.ts`](launcher/environment.ts) names, and then runs the result as a worker, with the harness's own
network and limits. A build is not limited by the proxy's allowlist: it uses the container runtime's own network, as
any `docker build` does, so whatever the environment needs from the internet, such as a browser for tests, comes in
while its image builds.

The harness applies these fields of the repo's own file:

| Field | In a worker |
| --- | --- |
| `image`, `build`, `features` | the devcontainer CLI builds the image from them |
| `forwardPorts` | each port opens on the Mac's 127.0.0.1 |
| `postCreateCommand` | runs in `/work` at `start` and `refresh`, and before `verify`'s check |
| `remoteUser` | the worker runs as this user, which must be the image's uid 1000 user |
| `name`, `customizations`, `portsAttributes`, `otherPortsAttributes` | nothing: only an editor reads them |

`start`, `refresh` and `verify` stop, naming everything in one message, when:

- the file sets any other field, such as `runArgs`, `mounts` or `postStartCommand`, since a worker would otherwise run
  differently from the editor;
- a feature asks for a run-time field such as `mounts`, `privileged`, `capAdd` or a lifecycle command other than
  `postCreateCommand`;
- the file sets `containerEnv` or `remoteEnv`: a worker's environment variables come from the harness alone, which never
  gives a worker a token.

What the base image declares, such as its default user, the harness layer replaces. The image must be Debian- or
Ubuntu-based, because the harness layer installs git, tmux and socat with apt-get.

`start` builds the environment as of the commit it starts from, `refresh` as of `main`, and `verify` as of the
candidate, so a change to the environment is checked in the environment it describes.

A forwarded port opens on the Mac's 127.0.0.1 at the same number, or the next free one when another worker holds it;
`start`, `list` and the dashboard show the link. A dev server in the worker can listen on its own localhost: the
harness relays each port through a listener in the worker on the port plus 10000, then a container on both networks
publishes it to the Mac's loopback only.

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

The proxy image and the harness layer are tagged with a hash of the files they are built from, such as
`harness-proxy:3f2a9c1e0b7d`, so the launcher knows which image its own code expects; a repo's worker image is tagged
with the first 12 characters of its environment image's id and the harness layer's hash, such as
`harness-worker-warp:8d01c2f4aa93-5be07a1c9e24`. `gateway up`, `start` and `dashboard` build an image that is missing
and replace a proxy or gateway container that runs an older image, or a gateway on another omp, and say what they did.
The gateway runs on the default environment's worker image. Running workers are left alone: `harness list` and the
dashboard mark one built on an older harness layer, and `refresh` moves it. They also mark a worker that lost a process
for lack of memory, and one whose container has stopped.

`harness upgrade` pulls this checkout of snippets (fast-forward only) and then does the same catch-up.

The broker stays on the host because it holds your provider accounts, and its OAuth refreshes write to your own
`~/.omp`. `gateway up` starts it in the background, records its pid in `~/.harness/broker.pid` and logs to
`~/.harness/broker.log`; it refuses when another process already holds 127.0.0.1:8765, and names that process. The
gateway runs from the omp version [`tools.json`](tools.json) names, in a container workers reach as `harness-gateway`.
`harness gateway status` shows both, and `harness gateway down` removes the gateway and stops the broker, after it saves
any OAuth refresh in flight. `start` refuses while the gateway is down.

`harness doctor` checks each part a worker depends on and names the fix for any that fails: Node, omp, the devcontainer
CLI, the broker on the host, its git `user.name` and `user.email`, docker, workers that lost a process for lack of
memory, the images, the proxy and gateway containers, and, from a throwaway worker, that the registry and gateway are
reachable while other hosts are not.

The gateway reaches the broker at `host.lima.internal`, Colima's name for the Mac's loopback. Set `HARNESS_HOST` for
another runtime, such as `host.docker.internal`.

## A change, start to finish

```sh
cd ~/code/warp && harness start         # worker warp/hopeful-otter: the repo from this checkout's origin, a generated name
harness list
harness attach hopeful-otter            # the worker's omp runs in tmux; detach with C-b d, scroll with the trackpad
                                        # starts a stopped worker and its omp session first
harness refresh hopeful-otter           # environment from main, latest tools.json versions, omp on the same session
harness finish hopeful-otter            # refuses uncommitted work; exports, then asks before retiring
harness verify hopeful-otter            # rebase onto main, build that environment, postCreateCommand, ./do check
harness publish hopeful-otter           # pushes the verified commit to main
harness publish hopeful-otter --branch 274-fix-export-surface   # or to a branch of that name
harness ship hopeful-otter [--branch <name>]                    # finish, verify and publish in one go
harness discard hopeful-otter           # drops the change: worker, token and record; asks first if work would be lost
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
every 10 seconds. `verify` writes the change rebased onto `main` to `candidate-<main>.bundle` there and records its result under the
`main` commit it ran on, so `publish` refuses once `main` moves. A change that no longer rebases cleanly starts again from `main`.

`discard` throws a change away at any stage. It asks first when the worker has commits that were never exported or
uncommitted changes, or when a finished change was never published; `--yes` skips the question.

## Dashboard

`harness dashboard` serves a page on `127.0.0.1:7777` (`--port` to change it) and prints its link. Each change shows
its state, how long its container has run, the omp, Bun, Ponytail and snippets versions it runs and how often it was
refreshed, a link to each omp session's transcript, and the actions its state allows: refresh, ship and finish while it
runs; verify, publish and ship once finished; discard at any stage. An action runs the same `harness` command, and its
output appears on the page. The page can't answer discard's question, so a discard that would lose work keeps the
change and says so.

A transcript is the session file copied out of the worker, or out of `agent.tar` once the worker has retired, and
rendered by the host's `omp --export`. The page loads the viewer's scripts from the web.

The link carries a token that the page trades for a cookie, and every action also posts the token. The server answers
only to `127.0.0.1` and `localhost` and accepts posts only from its own origin. `ship` and `publish` push with your git
login, so only this page can start them.

## Tests

`node --test 'harness/launcher/*.test.ts'` runs the launcher against real git and a local stand-in for the container
runtime.
