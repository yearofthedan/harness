export type Scratch = {
  within<T>(prefix: string, work: (folder: string) => T): T;
  readFrom(folder: string, name: string): Buffer;
};
