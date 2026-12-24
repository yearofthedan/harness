export type SessionTail = { title?: string; waiting: boolean; at: number; events: string[] };

type Part = { type?: string; text?: string; name?: string; intent?: string; arguments?: Record<string, unknown> };
type Message = { role?: string; content?: string | Part[]; stopReason?: string; errorMessage?: string };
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
  if (message.role !== 'user' && message.role !== 'assistant') return [];
  const said = parts(message).flatMap((part) => part.type === 'text' && part.text?.trim() ? [part.text]
    : part.type === 'toolCall' ? callLine(part) : []);
  const shown = message.role === 'user' ? said.map((text) => `you: ${text}`) : said;
  return [...shown, ...(message.errorMessage ? [`error: ${message.errorMessage}`] : [])].map(short);
};

// omp's `ask` tool holds the turn open while it waits for an answer.
const waitsForYou = (message: Message) => {
  if (message.role !== 'assistant') return false;
  const called = calls(message);
  return called.length === 0 || called.some((call) => call.name === 'ask');
};

// The agent's last call is `wait`, so it is idle until a subagent or background command reports back.
const idles = (messages: Message[]) =>
  calls(messages.findLast(({ role }) => role !== 'toolResult') ?? {}).some((call) => call.name === 'wait');

// Reads the end of an omp session file, skipping any line it cannot parse. Undefined when that holds no message.
export const sessionTail = (text: string): SessionTail | undefined => {
  const entries = text.split('\n').flatMap(parsed);
  const messages = entries.flatMap(({ type, timestamp, message }) => type === 'message' && message ? [{ message, timestamp }] : []);
  const last = messages.at(-1);
  if (last === undefined) return undefined;
  const title = entries.find((entry) => entry.type === 'title')?.title;
  return {
    ...(title ? { title: short(title) } : {}),
    waiting: waitsForYou(last.message),
    at: Date.parse(last.timestamp ?? ''),
    events: [...messages.flatMap(({ message }) => lines(message)),
      ...(idles(messages.map(({ message }) => message)) ? ['… waiting for a subagent or background command'] : [])].slice(-shownEvents),
  };
};
