export type BrokerHost = {
  spawnBroker(log: string): number;
  isBroker(pid: number): boolean;
  stopBroker(pid: number): Promise<void>;
  listening(port: number): Promise<boolean>;
  holder(port: number): number | undefined;
  brokerHealthy(): Promise<boolean>;
  brokerToken(): string;
  user: string;
};

export type BrokerState = { state: 'harness'; pid: number } | { state: 'other'; pid?: number } | { state: 'none' };
