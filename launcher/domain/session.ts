export type SessionTail = { title?: string; waiting: boolean; at: number; events: string[] };

type Part = { type?: string; text?: string; name?: string; arguments?: Record<string, unknown> };
type Message = { role?: string; content?: string | Part[]; stopReason?: string; errorMessage?: string };
type Entry = { type?: string; title?: string; timestamp?: string; message?: Message };

const shownEvents = 4;
const shownLength = 200;

const parsed = (line: string): Entry[] => {
  try {
    const entry: unknown = JSON.parse(line);
    return typeof entry === 'object' && entry !== null ? [entry] : [];
  } catch {
    return [];
  }
};

const short = (text: string) => {
  const line = text.trim().replace(/\s+/g, ' ');
  return line.length > shownLength ? `${line.slice(0, shownLength - 1)}…` : line;
};

const parts = ({ content }: Message): Part[] =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];

const calls = (message: Message) => parts(message).filter((part) => part.type === 'toolCall');

const callLine = ({ name = 'tool', arguments: given = {} }: Part) => {
  const subject = ['command', 'path', 'file_path', 'pattern', 'query', 'url'].map((key) => given[key]).find((value) => typeof value === 'string');
  return `$ ${name}${subject === undefined ? '' : ` ${subject}`}`;
};

const lines = (message: Message): string[] => {
  if (message.role !== 'user' && message.role !== 'assistant') return [];
  const said = parts(message).flatMap((part) => part.type === 'text' && part.text?.trim() ? [part.text]
    : part.type === 'toolCall' ? [callLine(part)] : []);
  const shown = message.role === 'user' ? said.map((text) => `you: ${text}`) : said;
  return [...shown, ...(message.errorMessage ? [`error: ${message.errorMessage}`] : [])].map(short);
};

// omp's `ask` tool holds the turn open while it waits for an answer.
const waitsForYou = (message: Message) => {
  if (message.role !== 'assistant') return false;
  const called = calls(message);
  return called.length === 0 || called.some((call) => call.name === 'ask');
};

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
    events: messages.flatMap(({ message }) => lines(message)).slice(-shownEvents),
  };
};
