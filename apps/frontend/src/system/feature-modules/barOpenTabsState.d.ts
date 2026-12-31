import type { BarOpenTabsSnapshot, BarOpenTabsDelta, BarOpenTabsDeltaQuery, BarOpenTabsNotice, BarRealtimeCursor } from '@bonni/core-contracts';
export type BarOpenTabsStateOptions = {
  fetchSnapshot(): Promise<BarOpenTabsSnapshot>;
  fetchDelta(query: BarOpenTabsDeltaQuery): Promise<BarOpenTabsDelta>;
  onSnapshot(snapshot: BarOpenTabsSnapshot): void;
  now?: () => number;
};
export declare function createBarOpenTabsState(options: BarOpenTabsStateOptions): {
  observe(notice: BarOpenTabsNotice | BarRealtimeCursor): void;
  refresh(): Promise<BarOpenTabsSnapshot | null>;
  offline(): void;
  online(): Promise<BarOpenTabsSnapshot | null>;
  close(): void;
  inspect(): { applied: BarRealtimeCursor | null; observed: BarRealtimeCursor | null; buffered: number; closed: boolean; online: boolean };
};
