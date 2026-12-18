export type Command = string | string[];

export type Environment = { image: string; forwardPorts: number[]; postCreate: Command[] };

export type CheckedEnvironment = Omit<Environment, 'image'> & { user?: string };
