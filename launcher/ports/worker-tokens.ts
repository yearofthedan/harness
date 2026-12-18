export type WorkerTokens = {
  admit(name: string, models: string[]): string;
  revoke(name: string): void;
  admitted(): string[];
};
