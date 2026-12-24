export type SessionTail = { title?: string; waiting: boolean; at: number; events: string[] };

type Part = { type?: string; text?: string; name?: string; intent?: string; arguments?: Record<string, unknown> };
type Message = { role?: string; attribution?: string; content?: string | Part[]; stopReason?: string; errorMessage?: string };
type Entry = { type?: string; title?: string; timestamp?: string; message?: Message };

const shownEvents = 4;
const textLength = 200;
const callLength = 90;

const parsed = (line: string): Entry[] => {
  try {
    const entry: unknown = JSON.parse(line);
    return typeof entry === 'object' && entry !== null ? [entry] : [];
  } catch {
    return [];
  }
};

const cut = (text: string, length: number) => {
  const line = text.trim().replace(/\s+/g, ' ');
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
};

const short = (text: string) => cut(text, textLength);

const parts = ({ content }: Message): Part[] =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];

const calls = (message: Message) => parts(message).filter((part) => part.type === 'toolCall');

const textOf = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;

const items = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === 'object' && item !== null) : [];

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

// omp's `ask` takes an HTML form; what it says without its tags reads as the question and its options.
const formText = (html: unknown) =>
  textOf(textOf(html)?.replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => entities[name] ?? ''));

// What a call is for: a question, the agents it starts, the intent omp records with it, or its plainest argument.
const purpose = ({ intent, arguments: given = {} }: Part) => {
  const started = items(given.tasks).flatMap((task) => textOf(task.name) ?? textOf(task.task) ?? []);
  return formText(given.html) ?? textOf(started.join(', ')) ?? textOf(intent)
    ?? ['i', 'title', 'name', 'command', 'path', 'file_path', 'pattern', 'query', 'url', 'task'].map((key) => textOf(given[key])).find(Boolean);
};

const housekeeping = ['wait', 'todo'];

const callLine = (call: Part): string[] => {
  if (housekeeping.includes(call.name ?? '')) return [];
  const why = purpose(call);
  return [cut(`→ ${call.name ?? 'tool'}${why === undefined ? '' : `: ${why}`}`, call.name === 'ask' ? textLength : callLength)];
};

const lines = (message: Message): string[] => {
  if (message.role !== 'assistant' && (message.role !== 'user' || message.attribution === 'agent')) return [];
  const said = parts(message).flatMap((part) => part.type === 'text' && part.text?.trim() ? [part.text]
    : part.type === 'toolCall' ? callLine(part) : []);
  const shown = message.role === 'user' ? said.map((text) => `you: ${text}`) : said;
  return [...shown, ...(message.errorMessage ? [`error: ${message.errorMessage}`] : [])].map(short);
};

type Turn = 'yours' | 'working' | 'exited';

// Reads whose turn it is from `<pane_dead> <pane_title>`. omp titles its pane `π > label` on your turn and `π ! label` when blocked
// on you, with a spinner there while it, a subagent or a background command works. Undefined when omp shows no state.
export const turnOf = (pane: string): Turn | undefined => {
  if (pane.startsWith('1')) return 'exited';
  const mark = /^0 [^\s:]+ (\S)( |$)/.exec(pane)?.[1];
  if (mark === undefined) return undefined;
  return mark === '>' || mark === '!' ? 'yours' : 'working';
};

const ended = (message: Message) => message.role === 'assistant' && calls(message).length === 0;

// What the session alone can tell: omp's `ask` tool holds the turn open while it waits for an answer.
const seemsYours = (message: Message) => ended(message) || calls(message).some((call) => call.name === 'ask');

const read = (text: string) => {
  const entries = text.split('\n').flatMap(parsed);
  const messages = entries.flatMap(({ type, timestamp, message }) => type === 'message' && message ? [{ ...message, at: Date.parse(timestamp ?? '') }] : []);
  return { title: entries.find((entry) => entry.type === 'title')?.title, messages, last: messages.at(-1) };
};

const callsLast = (messages: Message[], name: string) =>
  calls(messages.findLast(({ role }) => role !== 'toolResult') ?? {}).some((call) => call.name === name);

// The latest step of a subagent still at work. One that ended its turn or handed over its result with `yield` is not.
const step = (subagent: string) => {
  const { title = 'subagent', messages, last } = read(subagent);
  if (last === undefined || ended(last) || callsLast(messages, 'yield')) return [];
  const latest = messages.filter(({ role }) => role === 'assistant').flatMap(lines).at(-1) ?? 'starting';
  return [{ line: cut(`… ${title} ${latest}`, callLength), at: last.at }];
};

// Reads the ends of an omp session file and of its subagents', skipping any line it cannot parse. Undefined when the session holds
// no message.
export const sessionTail = (text: string, turn?: Turn, subagents: string[] = []): SessionTail | undefined => {
  const { title, messages, last } = read(text);
  if (last === undefined) return undefined;
  const waiting = turn === undefined ? seemsYours(last) : turn !== 'working';
  const steps = !waiting && (ended(last) || callsLast(messages, 'wait')) ? subagents.flatMap(step) : undefined;
  const idle = steps?.length === 0 ? ['… waiting for a subagent or background command'] : (steps ?? []).map(({ line }) => line);
  return {
    ...(title ? { title: short(title) } : {}),
    waiting,
    at: Math.max(last.at, ...(steps ?? []).map(({ at }) => at)),
    events: [...messages.flatMap(lines), ...idle, ...(turn === 'exited' ? ['omp has exited'] : [])].slice(-shownEvents),
  };
};
