// ─── Viewers per show ──────────────────────────────────────────────────────
//
// Whatnot's own after-show numbers, for working out why a show drew the
// crowd it did: how often Whatnot put it in front of people, how many of
// them tapped in, how many came through in all, and the most watching at
// once. A paid boost shows up here as a jump in how often it was seen.
//
// Whatnot doesn't know who hosted, so each show goes to whoever has the most
// sales-sheet rows while it was on air. Kept pure: the route hands in rows.

import type { WnShowAnalytics } from './types';
import { money } from './types';
import { businessDate } from './overview';
import { BUSINESS_TZ } from '../hostDay';

export type ViewerShow = {
  showId: string;
  title: string;
  /** When it went live (ISO), and that day in the business's time zone (YYYY-MM-DD). */
  startAt: string;
  date: string;
  minutes: number;
  /** Times Whatnot showed the show to someone. */
  impressions: number;
  /** Percent of those that were tapped; null with no impressions. */
  tapRate: number | null;
  /** Different people who came in. */
  visitors: number;
  /** The most watching at the same moment. */
  peak: number;
  shares: number;
  giveaways: number;
  buyers: number;
  firstTimeBuyers: number;
  sales: number;
  host: string | null;
};

/** One sales-sheet row, as far as matching a host goes. */
export type SheetMark = { at: number | null; date: string; host: string };

/** Anything shorter was a test or a false start, not a show. */
const MIN_MINUTES = 5;

/** The sheet's clock and Whatnot's don't agree to the minute. */
const SLACK_MS = 15 * 60_000;

export function viewerShows(
  analytics: WnShowAnalytics[],
  marks: SheetMark[],
  assigned: Record<string, string>,
): ViewerShow[] {
  const timed = marks.filter(m => m.at !== null).sort((a, b) => a.at! - b.at!);
  const hostsByDate = new Map<string, Set<string>>();
  for (const m of marks) {
    const set = hostsByDate.get(m.date) ?? new Set<string>();
    set.add(m.host);
    hostsByDate.set(m.date, set);
  }

  return analytics
    .filter(a => a.calculation_status === 'GENERATED' && a.start_time && (a.stream_minutes ?? 0) >= MIN_MINUTES)
    .map(a => {
      const start = Date.parse(a.start_time);
      const date = businessDate(a.start_time);
      const onlyHost = hostsByDate.get(date)?.size === 1 ? Array.from(hostsByDate.get(date)!)[0] : null;
      return {
        showId: a.show_id,
        title: a.title,
        startAt: a.start_time,
        date,
        minutes: a.stream_minutes,
        impressions: a.show_impression_count ?? 0,
        tapRate: a.show_clickthrough_rate ?? null,
        visitors: a.distinct_viewers_count ?? 0,
        peak: a.max_concurrent_viewers ?? 0,
        shares: a.buyer_shares_count ?? 0,
        giveaways: a.giveaway_orders_count ?? 0,
        buyers: a.buyers_count ?? 0,
        firstTimeBuyers: a.first_time_buyers_count ?? 0,
        sales: money(a.sales),
        host: hostOnAir(timed, start - SLACK_MS, start + a.stream_minutes * 60_000 + SLACK_MS)
          ?? onlyHost ?? assigned[a.show_id] ?? null,
      };
    })
    .sort((a, b) => b.startAt.localeCompare(a.startAt));
}

/** Whoever has the most sheet rows between from and to. */
function hostOnAir(timed: SheetMark[], from: number, to: number): string | null {
  let lo = 0, hi = timed.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (timed[mid].at! < from) lo = mid + 1; else hi = mid;
  }
  const count = new Map<string, number>();
  for (let i = lo; i < timed.length && timed[i].at! <= to; i++) {
    count.set(timed[i].host, (count.get(timed[i].host) ?? 0) + 1);
  }
  let best: string | null = null, most = 0;
  for (const [host, n] of Array.from(count)) if (n > most) { best = host; most = n; }
  return best;
}

// ─── Averages ──────────────────────────────────────────────────────────────

export type ViewerAverage = {
  key: string;
  label: string;
  shows: number;
  impressions: number;
  /** Over every impression in the group, so one tiny show can't swing it. */
  tapRate: number | null;
  visitors: number;
  peak: number;
};

export function averageOf(shows: ViewerShow[], key = 'all', label = 'All'): ViewerAverage {
  const n = shows.length;
  const impressions = shows.reduce((s, x) => s + x.impressions, 0);
  const taps = shows.reduce((s, x) => s + x.impressions * (x.tapRate ?? 0) / 100, 0);
  return {
    key, label, shows: n,
    impressions: n ? impressions / n : 0,
    tapRate: impressions > 0 ? (taps / impressions) * 100 : null,
    visitors: n ? shows.reduce((s, x) => s + x.visitors, 0) / n : 0,
    peak: n ? shows.reduce((s, x) => s + x.peak, 0) / n : 0,
  };
}

/** Averages per group, in the order the groups are given. */
export function averagesBy(
  shows: ViewerShow[],
  groups: { key: string; label: string }[],
  keyOf: (s: ViewerShow) => string | null,
): ViewerAverage[] {
  return groups
    .map(g => averageOf(shows.filter(s => keyOf(s) === g.key), g.key, g.label))
    .filter(a => a.shows > 0);
}

export const SLOTS = [
  { key: 'morning', label: 'Morning', hint: 'before 12 PM' },
  { key: 'afternoon', label: 'Afternoon', hint: '12 – 5 PM' },
  { key: 'evening', label: 'Evening', hint: 'after 5 PM' },
];

const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TZ, hour: 'numeric', hourCycle: 'h23' });

/** Which part of the business day a show went live in. */
export function slotOf(s: ViewerShow): string {
  const h = Number(hourFmt.format(new Date(s.startAt)));
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}
