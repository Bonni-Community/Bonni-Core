import type { BarOpenTabsSnapshot } from '@bonni/core-contracts';
export type BarOpenTabsConnectionOptions = {
  token: string;
  onSnapshot(snapshot: BarOpenTabsSnapshot): void;
  fetcher?: typeof fetch;
  Socket?: typeof WebSocket;
  target?: Pick<Window, 'location' | 'navigator' | 'addEventListener' | 'removeEventListener'>;
};
export declare function connectBarOpenTabsRealtime(options: BarOpenTabsConnectionOptions): {
  refresh(): Promise<BarOpenTabsSnapshot | null>;
  close(): void;
};
