// Tells the agent what the proxy that ../../README.md's "A worker's own hosts" describes does, since a refused request
// says little more than 403.

export const note = `## Network

This worker reaches the internet only over HTTPS through the harness proxy, and only the few hosts every worker may
reach plus any the builder has allowed for this one. Any other host is refused: a client reports a 403 from the proxy,
or only that the request failed. Do not try to get round a refusal.

When the task needs a refused host, ask the builder to allow it: name the host, say what you would read from it or
send to it, and why. They allow it from this worker's dashboard card, and you can then try again. Meanwhile, carry on
with the work that does not depend on it. When the task does not need the host, carry on without asking.
A subagent does not ask: it reports the host and the reason to the agent that started it.`;

export type Extension = {
  on(event: 'before_agent_start', handler: (event: { systemPrompt: string[] }) => { systemPrompt: string[] }): void;
};

export default function networkNote(pi: Extension): void {
  pi.on('before_agent_start', (event) => ({ systemPrompt: [...event.systemPrompt, note] }));
}
