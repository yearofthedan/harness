export type Carried = { carry: string[]; drop: string[] };

type Listing = Record<string, { value: unknown }>;

const within = (key: string, prefix: string) => key === prefix || key.startsWith(`${prefix}.`);

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const place = (into: Record<string, unknown>, path: string[], value: unknown) => {
  const [head = '', ...rest] = path;
  if (rest.length === 0) {
    into[head] = value;
    return;
  }
  const next = record(into[head]) ? into[head] : {};
  into[head] = next;
  place(next, rest, value);
};

export const carried = (listing: Listing, { carry, drop }: Carried): Record<string, unknown> => {
  const settings: Record<string, unknown> = {};
  for (const [key, { value }] of Object.entries(listing)) {
    if (!carry.some((prefix) => within(key, prefix)) || drop.some((prefix) => within(key, prefix))) continue;
    const kept = record(value)
      ? Object.fromEntries(Object.entries(value).filter(([name]) => !drop.some((prefix) => within(`${key}.${name}`, prefix))))
      : value;
    place(settings, key.split('.'), kept);
  }
  return settings;
};

const scalar = (value: unknown) => typeof value === 'string' ? JSON.stringify(value) : String(value);

export const yaml = (settings: Record<string, unknown>, indent = ''): string =>
  Object.entries(settings).map(([key, value]) => record(value)
    ? `${indent}${key}:\n${yaml(value, `${indent}  `)}`
    : `${indent}${key}: ${Array.isArray(value) ? JSON.stringify(value) : scalar(value)}\n`).join('');
