import { useSyncExternalStore } from 'react';
import { HOST_CHAMPION_ICONS, PACK_CHAMPION_ICONS } from './gameIcons';
import { HOST_CHAMPION_ICONS_REQUEST, parseHostChampionIcons } from '../hostChampionIcons';

// Champion portraits come from the asset pack (keyed by hero id), or — in a build made
// for a host application — from the page that frames the creator, which sends them
// once after start (src/lib/hostChampionIcons.ts). Without either the map stays empty
// and callers render their no-portrait fallback, as for any hero id nobody knows.
const CHAMPION_ICON_MAP = new Map<number, string>();

for (const [stem, src] of Object.entries(PACK_CHAMPION_ICONS)) {
  const id = Number(stem);
  if (!Number.isFinite(id) || id <= 0) continue;
  CHAMPION_ICON_MAP.set(id, src);
}

// Sheep easter egg: ~10% of champ icons swapped to a sheep, decided once per fill
// so the set stays stable for the whole session.
// Active on: Feb 4, Apr 1, Apr 2, Apr 19, Apr 20.
const SHEEP_CHAMP_ID = 700000;
const _today = new Date();
const _m = _today.getMonth(); // 0-based
const _d = _today.getDate();
const _isSheepDay =
  (_m === 1 && _d === 4) || // Feb 4
  (_m === 3 && (_d === 1 || _d === 2 || _d === 19 || _d === 20)); // Apr 1/2/19/20
function applySheepDay(): void {
  if (!_isSheepDay) return;
  const sheepUrl = CHAMPION_ICON_MAP.get(SHEEP_CHAMP_ID);
  if (!sheepUrl) return;
  for (const [id] of CHAMPION_ICON_MAP) {
    // leave the sheep entry itself alone so it resolves normally
    if (id !== SHEEP_CHAMP_ID && Math.random() < 0.1) {
      CHAMPION_ICON_MAP.set(id, sheepUrl);
    }
  }
}
applySheepDay();

function championIconUrl(id?: number | null): string | undefined {
  if (id === undefined || id === null) return undefined;
  const numeric = Number(id);
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  return CHAMPION_ICON_MAP.get(numeric);
}

// A fresh lookup function over the current map; a new identity tells React it changed.
const freshLookup = () => (id?: number | null) => championIconUrl(id);
// The lookup components read. Replaced by a NEW function when the host's portraits
// arrive, so every component holding it sees a changed value and redraws.
let lookup = freshLookup();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getLookup = () => lookup;

// Host build in a frame: ask the parent once, take its first well-formed answer.
if (HOST_CHAMPION_ICONS && typeof window !== 'undefined' && window.parent !== window) {
  const onMessage = (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const icons = parseHostChampionIcons(event.data);
    if (!icons) return;
    window.removeEventListener('message', onMessage);
    for (const [id, url] of icons) CHAMPION_ICON_MAP.set(id, url);
    applySheepDay();
    lookup = freshLookup();
    listeners.forEach((listener) => listener());
  };
  window.addEventListener('message', onMessage);
  // The parent's origin is not known to the creator; the request carries no data.
  window.parent.postMessage({ type: HOST_CHAMPION_ICONS_REQUEST }, '*');
}

/**
 * The portrait lookup for a component: hero id → image URL, or undefined. The returned
 * function changes when the host's portraits arrive, so the component redraws with them.
 */
export function useChampionIconLookup(): (id?: number | null) => string | undefined {
  return useSyncExternalStore(subscribe, getLookup, getLookup);
}
