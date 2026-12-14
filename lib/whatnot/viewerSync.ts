// ─── Keeping show numbers current ──────────────────────────────────────────
//
// Whatnot keeps adjusting a show's numbers for days after it ends — visitors
// especially — and the copy saved when a show ends (the webhook does that) is
// often a first draft. Nothing went back for them, so the Viewers section
// showed shows missing, undercounted, or with 0 visitors.
//
// Opening it now tops the store up in the background: every recent show is
// re-read once per server start, the last two weeks every few hours, and any
// show Whatnot hasn't finished counting until it has.

import { whatnot, mapLimit } from './client';
import * as store from './store';
import type { WnShow, WnShowAnalytics } from './types';

/** No more often than this, however often the page is opened. */
const EVERY_MS = 10 * 60_000;
/** Newest ended shows looked at. Covers well over the section's 28 days. */
const LOOKBACK = 80;
/** Numbers are still moving this long after a show… */
const SETTLING_DAYS = 14;
/** …so those are re-read this often. */
const RECHECK_MS = 6 * 3_600_000;

let lastStart = 0;
let running: Promise<void> | null = null;
/** When each show was last read since this server started. */
const readAt = new Map<string, number>();

export const viewerTopUpRunning = (): boolean => running !== null;

/** Starts a top-up in the background if one is due. True while one is running. */
export function topUpViewerNumbers(now = Date.now()): boolean {
  if (running) return true;
  if (now - lastStart < EVERY_MS) return false;
  lastStart = now;
  running = topUp(now)
    .catch(e => console.error('whatnot/viewers: top-up failed', e))
    .finally(() => { running = null; });
  return true;
}

function due(s: WnShow, a: WnShowAnalytics | undefined, now: number): boolean {
  // Cancelled, private and rehearsal shows never get numbers.
  if (a?.calculation_status === 'WILL_NOT_BE_CALCULATED') return false;
  const last = readAt.get(s.id);
  if (last === undefined || a?.calculation_status !== 'GENERATED') return true;
  const ended = Date.parse(s.ended_at ?? a.start_time);
  return now - ended < SETTLING_DAYS * 86_400_000 && now - last > RECHECK_MS;
}

async function topUp(now: number): Promise<void> {
  const shows = await whatnot.listShows('ended', { max: LOOKBACK });
  if (shows.length) store.putShows(shows);

  const have = store.getAnalytics();
  const todo = shows.filter(s => due(s, have[s.id], now));
  const rows: WnShowAnalytics[] = [];
  await mapLimit(todo, 4, async s => {
    try {
      rows.push(await whatnot.getShowAnalytics(s.id));
      readAt.set(s.id, Date.now());
    } catch {
      // Not ready, or an old show that 404s; asked again next time.
    }
  });
  if (rows.length) store.putAnalytics(rows);
}
