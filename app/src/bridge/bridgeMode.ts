import type { NavSection } from '../nav';

/**
 * The bridge interface is a second shell for the same budget. It is a device
 * preference like the theme: it says nothing about the budget, so it never
 * enters the dataset, the sync payload or the budget changelog.
 *
 * A build can also start in it (VITE_BRIDGE_DEFAULT=1), which is how the test
 * iPhone build ships without changing the release default.
 */
export const BRIDGE_PREFERENCE_KEY = 'financehub.bridge.v1';

export type BridgeChoice = 'bridge' | 'standard';

const buildDefault = (): BridgeChoice => {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return env?.VITE_BRIDGE_DEFAULT === '1' ? 'bridge' : 'standard';
};

/** The choice this build starts with before the device saves one. */
export const BRIDGE_BUILD_DEFAULT: BridgeChoice = buildDefault();

function deviceStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readBridgeChoice(storage: Storage | null = deviceStorage()): BridgeChoice {
  try {
    const saved = storage?.getItem(BRIDGE_PREFERENCE_KEY);
    if (saved === 'bridge' || saved === 'standard') return saved;
  } catch {
    /* a blocked store falls back to the build default */
  }
  return BRIDGE_BUILD_DEFAULT;
}

export function writeBridgeChoice(choice: BridgeChoice, storage: Storage | null = deviceStorage()): boolean {
  try {
    storage?.setItem(BRIDGE_PREFERENCE_KEY, choice);
    return Boolean(storage);
  } catch {
    return false;
  }
}

const pad2 = (value: number) => String(value).padStart(2, '0');

/** "01.03": the sector and its station, in the order the menu shows them. */
export function stationCode(sectorIndex: number, stationIndex: number): string {
  return `${pad2(sectorIndex + 1)}.${pad2(stationIndex + 1)}`;
}

export interface StationRef {
  id: string;
  label: string;
  group: string;
  sectorIndex: number;
  stationIndex: number;
  code: string;
}

export function stationList(nav: NavSection[]): StationRef[] {
  return nav.flatMap((sector, sectorIndex) =>
    sector.items.map((item, stationIndex) => ({
      id: item.id,
      label: item.label,
      group: sector.group,
      sectorIndex,
      stationIndex,
      code: stationCode(sectorIndex, stationIndex),
    })),
  );
}

export function stationAt(nav: NavSection[], id: string): StationRef | undefined {
  return stationList(nav).find((station) => station.id === id);
}

export function sectorIndexAt(nav: NavSection[], id: string): number {
  const at = nav.findIndex((sector) => sector.items.some((item) => item.id === id));
  return at < 0 ? 0 : at;
}

/**
 * A swipe moves through the open sector only: crossing into another sector
 * would change the console's lit key under the thumb, which reads as a jump.
 */
export function neighbours(nav: NavSection[], id: string): { prev: string | null; next: string | null } {
  for (const sector of nav) {
    const at = sector.items.findIndex((item) => item.id === id);
    if (at < 0) continue;
    return {
      prev: at > 0 ? sector.items[at - 1].id : null,
      next: at < sector.items.length - 1 ? sector.items[at + 1].id : null,
    };
  }
  return { prev: null, next: null };
}

/**
 * A TNG-style stardate: a year base plus the fraction of the year that has
 * passed, so the number always rises and never repeats. It is decoration only.
 */
export function stardateFor(date: Date): string {
  const year = date.getFullYear();
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  const now = Date.UTC(year, date.getMonth(), date.getDate(), date.getHours(), date.getMinutes());
  const through = (now - start) / (end - start);
  const value = 41000 + (year - 1987) * 1000 + through * 1000;
  return value.toFixed(1);
}

export function clockFor(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}
