export type AutoShipList = {
  repos(): string[];
  set(repo: string, on: boolean): void;
  file: string;
};
