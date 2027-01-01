# harness

Runs each agent change in its own disposable container. A worker holds a private checkout and one revocable model
token. Every other credential stays on the host, and the host pushes only a change it has verified on current `main`.

**Reader:** whoever sets up the harness on a Mac and drives changes through it.

## What runs where

| Part | Runs | Holds |
| --- | --- | --- |
| Worker, one per change | Container on the `harness` network, which has no route out | `/work` checkout, its repo's mirror, read-only at `/mirror`, which is its `origin`, omp with the snippets and harness plugins, its own gateway token |
| `harness-proxy` | Container on `harness` and the default network | Proxy on 8888 that tunnels HTTPS to the hosts in `image/proxy/allow`, and to the hosts [allowed for the worker that asks](#a-workers-own-hosts) |
| `harness-<repo>-<change>-port-<port>`, one per forwarded port | Container on `harness` and the default network | Publishes the worker's port on the Mac's 127.0.0.1 |
| `harness-gateway` | Container on `harness` and the default network, running `omp auth-gateway` on 4000 | Model calls on a worker's behalf, checked against `~/.harness/gateway/clients.json`; the broker's token |
| `omp auth-broker` | Host, on 127.0.0.1:8765 | Provider accounts, OAuth refresh |
| `harness` | Host | Mirrors, run records, ship logs; pushes with your own git login |
| `harness watch` | Host, in the background | Ships requests from workers of the repos listed in `~/.harness/auto-ship`, with your git login |

Each worker image is the repo's own environment with the harness layer on top. The environment comes from the repo's
`.devcontainer/devcontainer.json` (see [A repo's environment](#a-repos-environment)) or, for a repo without one, from
[`image/default/`](image/default/devcontainer.json), which provides Node with pnpm. The layer adds git, tmux and its
[`tmux.conf`](image/worker/tmux.conf), a UTF-8 locale, the proxy settings and the harness's own scripts
([`image/worker/Containerfile`](image/worker/Containerfile)). omp starts with
[`image/worker/omp/config.yml`](image/worker/omp/config.yml) as a `--config` overlay, which outranks a checkout's
`.omp/config.yml`. Worker tokens may call the models in [`gateway/models.json`](gateway/models.json), and a worker's
omp routes each provider named there through the gateway under that provider's own name.

Your omp settings for workers, their models included, live in `~/.harness/omp/config.yml`. `harness settings` opens the
file in `$VISUAL` or `$EDITOR` (`vi` when neither is set); an editor that returns at once needs its wait flag, such as
`code --wait`. The first `start` or `settings` creates the file from the groups of your own omp settings that
[`omp-settings.json`](omp-settings.json) lists, which are the ones that work in a container; credentials, host paths and
speech stay on the host. Every worker gets the file as its omp config, under the overlay, and
`harness refresh <change>` gives a running worker your edits. `harness list` and the dashboard mark a worker whose
settings are older than the file.

A worker commits as you: `start` and `refresh` copy your host's git `user.name` and `user.email` into the worker
checkout's git config, and both refuse while either is unset.

These are installed when a worker starts, so they stay current without an image rebuild:

- omp and Bun, at the versions [`tools.json`](tools.json) names (`latest`, or a pinned version), installed once per
  version pair into the `harness-tools` volume, which workers mount read-only;
- the snippets repo at the ref `tools.json` names (`latest` is the default branch), from a mirror under
  `~/.harness/tools/`, registered as a local marketplace; from it a worker installs `dev-skills@snippets` and
  `dev-mainline@snippets`;
- [`harness-worker`](plugin/package.json), from the commit the host's harness checkout is on, so a worker's requests match the
  launcher that started or last refreshed it;
- whatever the environment's `postCreateCommand` installs, such as the repo's dependencies. Three shared volumes keep a
  pnpm install fast: `harness-pnpm-store` holds the packages, `harness-corepack` the pnpm version the repo's
  `packageManager` names, and `harness-pnpm-cache` pnpm's metadata, which records a lockfile already checked against its
  supply-chain policies.

`run.json` records the omp, Bun, snippets and harness versions each worker used, in order.

`refresh` first fetches the repo's mirror, so `git fetch origin` in the worker then sees `main` as of the refresh. It
builds the environment from `main` again and runs its `postCreateCommand`, then brings the worker to the versions
a new worker would get. The checkout, its uncommitted edits and the token stay. omp restarts on the worker's own
session id (`--session-id`), so the conversation carries on, and omp migrates older session files forward. A turn in
progress is cut off, so refresh between turns. A worker whose image is no longer the current one, because the
environment on `main` or the harness layer changed, moves to the current one: its container is replaced, and its
checkout volume and `~/.omp` (token, sessions, lessons) come along.

When omp exits right after it starts, `start` and `refresh` print what it left in its tmux pane, which stays open for
`attach`.

## Images and the mouse

`harness attach` shows images inline in [Ghostty](https://ghostty.org) or kitty. omp is told to send kitty graphics
whatever terminal attaches, so another one shows blank space or stray characters where an image belongs.

A click in a worker's main session goes to omp. Shift+drag selects text with your terminal, and the trackpad scrolls
tmux's history.

For images, the worker's tmux passes escape sequences through, so anything running in an attached worker can send your
terminal what tmux would otherwise drop. A worker can write your clipboard with or without this, since tmux forwards
that itself. Ghostty allows it without asking; `clipboard-write = ask` in its config makes it ask first.

## A repo's environment

A repo describes its environment in a standard `.devcontainer/devcontainer.json`, which VS Code, Codespaces and other
dev container tools read too. The harness builds it with the official devcontainer CLI, which `npx` runs at the
version [`launcher/adapters/docker/environment.ts`](launcher/adapters/docker/environment.ts) names, and then runs the
result as a worker, with the harness's own network and limits. A build is not limited by the proxy's allowlist: it uses
the container runtime's own network, as any `docker build` does, so whatever the environment needs from the internet,
such as a browser for tests, comes in while its image builds.

The harness applies these fields of the repo's own file:

| Field | In a worker |
| --- | --- |
| `image`, `build`, `features` | the devcontainer CLI builds the image from them |
| `forwardPorts` | each port opens on the Mac's 127.0.0.1 |
| `postCreateCommand` | runs in `/work` at `start` and `refresh`, and before `ship`'s check |
| `remoteUser` | the worker runs as this user, which must be the image's uid 1000 user |
| `name`, `customizations`, `portsAttributes`, `otherPortsAttributes` | nothing: only an editor reads them |

`start`, `refresh` and `ship` stop, naming everything in one message, when:

- the file sets any other field, such as `runArgs`, `mounts` or `postStartCommand`, since a worker would otherwise run
  differently from the editor;
- a feature asks for a run-time field such as `mounts`, `privileged`, `capAdd` or a lifecycle command other than
  `postCreateCommand`;
- the file sets `containerEnv` or `remoteEnv`: a worker's environment variables come from the harness alone, which never
  gives a worker a token.

What the base image declares, such as its default user, the harness layer replaces. The image must be Debian- or
Ubuntu-based, because the harness layer installs git, tmux and socat with apt-get.

`start` builds the environment as of the commit it starts from, `refresh` as of `main`, and `ship` as of the
commit it is about to push, so a change to the environment is checked in the environment it describes.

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
git clone https://github.com/yearofthedan/harness ~/code/harness && cd ~/code/harness
./do setup                              # once: links harness into ~/.local/bin, starts an empty client list
harness gateway up                      # builds the images, starts the broker on the host and the gateway container
```

## Staying current

The proxy image and the harness layer are tagged with a hash of the files they are built from, such as
`harness-proxy:3f2a9c1e0b7d`, so the launcher knows which image its own code expects; a repo's worker image is tagged
with the first 12 characters of its environment image's id and the harness layer's hash, such as
`harness-worker-warp:8d01c2f4aa93-5be07a1c9e24`. `gateway up`, `start`, `allow` and `dashboard` build an image that is missing
and replace a proxy or gateway container that runs an older image, or a gateway on another omp, and say what they did.
The gateway runs on the default environment's worker image. Running workers are left alone: `harness list` and the
dashboard mark one built on an older harness layer, and `refresh` moves it. `refresh` installs omp and Bun through the
default environment's worker image, so it builds that image when it is missing; a failed build leaves the worker as it
was. The gateway moves onto the new image at the next `gateway up`, `start` or `dashboard`. `harness list` and the
dashboard also mark a worker that lost a process for lack of memory, and one whose container has stopped.
Each worker, and each throwaway runner that checks a change, may use up to 5 GiB of memory, so one that runs away loses
its own processes before it starves the others.

`harness upgrade` pulls the harness's own checkout (fast-forward only) and then does the same catch-up.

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
harness refresh hopeful-otter           # environment from main, current tools and plugins, omp on the same session
harness ship hopeful-otter              # rebase its commits onto main, check them, push them to main; it keeps running
harness ship hopeful-otter --branch 274-fix-export-surface   # or push them to a branch of that name
harness allow hopeful-otter api.example.com   # let this worker, and no other, reach a host
harness discard hopeful-otter           # drops the change: worker, token and record; asks first if work would be lost
```

`start` takes the repo from the checkout it runs in, and its `origin` is where the first start clones the mirror from.
Outside a checkout, name the repo: `harness start warp` for one already mirrored, `harness start yearofthedan/warp` to
clone it from GitHub, or `--from <git url>` for any other remote. `--name <change>` names the change; otherwise it gets
a generated name, since a worker often starts before anyone knows what it will change. Every other command takes the
change's name alone, or `<repo>/<change>` when two repos have a change of that name.

`ship` carries what the worker has committed and `main` lacks. It refuses while the worker has uncommitted changes. It
fetches the mirror, rebases the commits onto `main` in a fresh clone, and checks the result as a new environment would:
the environment built at that commit, its `postCreateCommand`, then `./do check` in a throwaway runner. Then it pushes
to `main`, or with `--branch` to that branch, which it overwrites only while the branch still points at its own last push. The worker
keeps running, so its agent can go on; a later `ship` carries only its new commits.

Each attempt is a line in the change's `log.jsonl`, under `~/.harness/runs/<repo>/<change>/`: when, the worker's
commit, the target and the `main` it ran on, and whether it shipped, failed its check, had its push refused or
conflicted. A refused push to `main` gets one more rebase and check at once, since `main` may have moved during the check. A
failed check leaves `main` as it was and writes the change, rebased onto it, to `candidate.bundle` beside the log.

A worker turns `stuck` when its commits conflict with `main`, or on its second failed attempt in a row; `list` and the
dashboard show why. A shipped attempt makes it `running` again. A repo whose `main` takes changes only by pull request
refuses the push to `main`, and the reason then names `--branch`.

`discard` throws a change away. It asks first when the worker has uncommitted changes or unshipped commits;
`--yes` skips the question. It removes the worker's token from `clients.json`, which the gateway rereads every 10
seconds.

## Shipping from the worker

A worker asks the host to ship by writing to request folders mounted from its run. The [`integrate`](plugin/extensions/integrate.ts) tool of
[`harness-worker`](plugin/package.json), the plugin installed only in workers, rebases the branch onto `origin/main` and
writes the request. Each answer from the host reaches the session as a message: a failure at the agent's next step, any other answer at its
next turn. Only a `done` request waits for its answer. The folders hold:

```text
~/.harness/runs/warp/hopeful-otter/
├── out/            /harness/out in the worker, read-write: its requests
│   ├── 3.json      {"done": false}
│   └── 3.bundle    the commits the worker's origin/main lacks
└── in/             /harness/in in the worker, read-only: the host's answers
    ├── watching    when the watcher last saw this worker
    ├── 3.json      {"result": "shipped", "commit": "e81f03a…", "main": "4b7a1d2…"}
    └── 3.log       what ship printed: the rebase, postCreateCommand and the repo's check
```

`harness watch` ships these requests for the repos listed in `~/.harness/auto-ship`, one repo name a line, with `#`
starting a comment. The dashboard's switch keeps the file's other lines and comments as written. List a repo when you
trust its check to put a change on `main` unreviewed; every other repo ships when you run `harness ship`. The watcher
records its pid in `~/.harness/watch.pid` and logs to `~/.harness/watch.log`:

- `gateway up` starts it in the background;
- `start` starts it when it is stopped;
- `gateway status` reports it;
- `gateway down` stops it once the attempt in progress ends.

`harness watch` runs it in the foreground instead, and refuses while the background watcher runs.

Every 10 seconds the watcher rewrites `in/watching` for each worker of a listed repo, and picks up requests that have no
answer yet. It runs one `harness ship <change> --request <n>` at a time per repo, for the request that came first, and
writes what it prints to `in/<n>.log`. When a worker has sent several, the newest carries the others' commits, and they
are answered `carried`. Every minute it fetches each listed repo's mirror, so a worker's `origin` stays close to `main`.
When an attempt leaves a worker `stuck`, it posts a macOS notification. A ship that ends without writing an answer is
tried again a minute later.

`ship --request <n>` reads only regular files from `out/`, checks the bundle against the mirror, and answers `shipped`,
`failed` or `stuck` in `in/<n>.json`. An attempt that stops on an error is answered `failed` and counts towards
`stuck` like a failed check. One `ship` runs per change at a time: it holds `ship.lock` in
`~/.harness/runs/<repo>/<change>/`, and a second `ship` leaves its request unanswered, so the watcher tries it again a
minute later. A request with `"done": true` ends the worker once its commits are on `main`, and
its bundle may be left out when there is nothing more to ship. It answers `done`, keeps the worker's sessions and
`implement` notes as `agent.tar` and its `log.jsonl` in `~/.harness/history/<repo>/<change>/`, then removes the
worker, its token and its run.

`refresh` moves a worker onto a new container when its image has changed or its request or shared folder is missing
on the host.

## A worker's own hosts

Every worker reaches the hosts in [`image/proxy/allow`](image/proxy/allow). To let one worker reach another host, run
`harness allow <change> <host>` or use its dashboard card. It applies from the worker's next connection, without a restart, and
only to HTTPS on port 443. A host is one full public name: wildcards, IP addresses and names ending in `.internal`, `.local` or
`.localhost` are refused. An agent can't allow a host itself.

The host stays allowed until the change is done or discarded, or until `harness disallow <change> <host>`, which leaves
connections that are already open. The throwaway runner in which `ship` checks a change gets none of the worker's hosts, so a
check that needs one fails there.

**Before you allow a host,** consider what it can receive and send. It can receive whatever the worker holds, its repo's history
included, and what the agent reads there can steer it. On a service where anyone can have an account, such as `api.github.com` or a
storage host, a stranger can do both. The dashboard warns when a worker with hosts of its own is in a repo on the auto-ship list.
Workers can also reach each other, so one worker can use another's hosts if both cooperate.

A card lists the latest hosts the proxy refused its worker in the last day, up to 20, each with a button that allows it. The agent
chooses which hosts it asks for, so read a name before you allow it. A card leaves out `catalog.stencil.so`, omp's model
catalog, which omp asks for at every start and works without; the refused log still lists it.

The [`network-note`](plugin/extensions/network-note.ts) extension tells each agent that other hosts are refused, and to ask
you for one its task needs.

The proxy is [Smokescreen](https://github.com/stripe/smokescreen), Stripe's proxy for outgoing traffic. The Go code in
[`image/proxy`](image/proxy) tells it which worker is asking, by the worker's address on the `harness` network, and which hosts that
worker may reach, from `~/.harness/reach/hosts/`. The proxy connects only to public addresses, so an allowed name that points at your
machine or network still fails. Each worker can hold at most 128 connections.

The proxy logs to `~/.harness/reach/log/`:

- `<container>.opened.jsonl`: the allowed hosts the worker asked for, each at most once a minute;
- `<container>.closed.jsonl`: the bytes each finished connection sent and received;
- `<container>.refused.jsonl`: the hosts it was refused, each at most once a minute. It is removed with the worker; the others stay.

A log that reaches 1 MB moves to `<name>.1`, replacing the one before it, so a worker that makes enough connections can push out its
own older entries.

## The shared folder

Each worker has a folder it shares with the host, `~/.harness/shared/<repo>/<change>/` on the host and
`/harness/shared` in the worker, read-write. The harness never removes it, even after `done` or `discard`. A plugin
in the worker decides what goes there, and the harness only counts the incidents in it, for the dashboard.

`harness-worker`'s [`share-lessons`](plugin/extensions/share-lessons.ts) points the worker's `~/.omp/agent/lessons` at
`/harness/shared/lessons`, moving any incidents already captured there. Each incident a worker captures is then on the
host as soon as it is written. To assess workers' incidents along with the host's own, add this line to
`lessons/sources` in the agent directory that `omp config path` prints:

```text
~/.harness/shared/*/*/lessons/inbox.md
```

The folder's path names the worker each incident came from.

## Dashboard

`harness dashboard` serves a page on `127.0.0.1:7777` (`--port` to change it) and prints its link. The page shows:

- how many changes are in each state, and whether the broker, gateway and watcher are running; the line under the
  header is cut while a change is stuck;
- a section per repo, with a switch that adds it to or removes it from the auto-ship list
  ([Shipping from the worker](#shipping-from-the-worker));
- a card per change, the stuck ones first, then those waiting for you: its state and why it is stuck if it is, the title
  and latest events of its omp session, its forwarded ports, its ships so far, the request in hand with the latest lines of its output, and `ship`, plus `refresh` when its image or omp settings are old;
- on a card, the hosts only that worker may reach and those the proxy refused it ([A worker's own hosts](#a-workers-own-hosts));
- under a card's **more**: refresh, ship to another branch, discard, allowing or removing a host, the `harness attach` command, each omp session's
  transcript, earlier requests with their answers, how long its container has run, and the omp, Bun, snippets
  and harness versions it runs;
- how many lesson incidents wait to be assessed, on this machine and from each worker
  ([The shared folder](#the-shared-folder));
- the runs: every `harness` command that changes something, from the page or a terminal, with its steps and output;
- the hosts every worker can reach through the proxy, from [`image/proxy/allow`](image/proxy/allow), the models the gateway
  allows them, and the models your worker settings pick.

A request's number links to what `harness ship` printed for it. An agent is waiting for you when omp
shows it is your turn, with no subagent or background command still at work, and no ship request is unanswered. The page reloads itself every 15 seconds, or every 3 while a
command runs or an agent works, and waits while a **more** menu is open or text is selected.

An action runs the same `harness` command, and its output appears on the page. The page can't answer discard's
question, so a discard that would lose work keeps the change and says so.

A transcript is the session file copied out of a running worker, and rendered by the host's `omp --export`. The page loads the viewer's scripts from the web.

The link carries a token that the page trades for a cookie, and every action and auto-ship switch also posts the
token. The server answers
only to `127.0.0.1` and `localhost` and accepts posts only from its own origin. `ship` pushes with your git login, so only
this page can start it.

## Tests

`./do check` runs the tests and then warp against [`warp.yaml`](warp.yaml), as CI does. The tests cover the domain, the
worker plugin and `./do setup`, and run the launcher against real git and a local stand-in for the container runtime.
