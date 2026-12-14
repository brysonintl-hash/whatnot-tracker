'use client';

// ─── Viewers ───────────────────────────────────────────────────────────────
//
// Whatnot's after-show numbers for the date being looked at, against the
// shows before it: is the show not being seen, not being tapped, or are
// people coming in and leaving? Then which start times and hosts hold the
// most people at once, and every show in the window.
//
// Each of the four numbers keeps one color everywhere it appears (checked
// for color-blind separation in light and dark), always beside its icon and
// name; green and red are kept for better/worse than usual.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Channel } from '@/lib/sampleData';
import { BUSINESS_TZ } from '@/lib/hostDay';
import {
  averageOf, averagesBy, slotOf, SLOTS,
  type ViewerAverage, type ViewerShow,
} from '@/lib/whatnot/viewers';

/** The averages and the table reach this far back from the date being looked at. */
const WINDOW_DAYS = 28;
/** While the server tops up from Whatnot, ask again this often, this many times. */
const POLL_MS = 3000;
const MAX_POLLS = 20;

type Load =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; shows: ViewerShow[]; connected: boolean; refreshing: boolean; updated: boolean; note?: string };

// ─── Formatting ────────────────────────────────────────────────────────────

const int = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (n: number | null) => (n === null ? '—' : `${n.toFixed(1)}%`);
const usd = (n: number) => '$' + Math.round(n).toLocaleString('en-US');

function dur(mins: number): string {
  const h = Math.floor(mins / 60), m = Math.round(mins % 60);
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}

const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TZ, hour: 'numeric', minute: '2-digit' });

// "2026-12-13" → "Sun 12/13"
function dayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  return `${wd} ${m}/${d}`;
}

function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const initials = (name: string) => name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();

// ─── Pieces ────────────────────────────────────────────────────────────────

// Written as a property: `ease-[…]` also matches the animate plugin's utility, so Tailwind drops it.
const EASE = '[transition-timing-function:cubic-bezier(0.16,1,0.3,1)]';

// The site-wide legacy table styles paint every header cell and turn hovered
// cells amber; these tables style their own rows, so those are switched off.
const TABLE = 'w-full text-sm [&_th]:bg-transparent [&_th]:border-0 [&_td]:border-0 [&_tr:hover_td]:bg-transparent';
const HEAD_ROW = 'bg-slate-50/80 dark:bg-slate-900/40 text-[10px] font-bold uppercase tracking-wide text-slate-400 whitespace-nowrap';

function Icon({ d, className = 'w-4 h-4' }: { d: string | string[]; className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden>
      {(Array.isArray(d) ? d : [d]).map(p => <path key={p} strokeLinecap="round" strokeLinejoin="round" d={p} />)}
    </svg>
  );
}

const ICONS = {
  eye: ['M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z', 'M15 12a3 3 0 11-6 0 3 3 0 016 0z'],
  tap: 'M15.042 21.672L13.684 16.6m0 0l-2.51 2.225.569-9.47 5.227 7.917-3.286-.672zM12 2.25V4.5m5.834.166l-1.591 1.591M20.25 10.5H18M7.757 14.743l-1.59 1.59M6 10.5H3.75m4.007-4.243l-1.59-1.59',
  users: 'M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z',
  fire: ['M15.362 5.214A8.252 8.252 0 0112 21 8.25 8.25 0 016.038 7.048 8.287 8.287 0 009 9.6a8.983 8.983 0 013.361-6.867 8.21 8.21 0 003 2.48z', 'M12 18a3.75 3.75 0 00.495-7.467 5.99 5.99 0 00-1.925 3.546 5.974 5.974 0 01-2.133-1A3.75 3.75 0 0012 18z'],
  sunrise: 'M3 18h18M6.5 18a5.5 5.5 0 0111 0M12 6v2.5M5.6 9.6l1.7 1.7M18.4 9.6l-1.7 1.7',
  sun: 'M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z',
  moon: 'M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z',
  clock: 'M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z',
  list: 'M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zM3.75 12h.007v.008H3.75V12zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm-.375 5.25h.007v.008H3.75v-.008zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z',
  chevron: 'M8.25 4.5l7.5 7.5-7.5 7.5',
  bulb: 'M12 18v-5.25m0 0a6.01 6.01 0 001.5-.189m-1.5.189a6.01 6.01 0 01-1.5-.189m3.75 7.478a12.06 12.06 0 01-4.5 0m3.75 2.383a14.406 14.406 0 01-3 0M14.25 18v-.192c0-.983.658-1.823 1.508-2.316a7.5 7.5 0 10-7.517 0c.85.493 1.509 1.333 1.509 2.316V18',
  check: 'M4.5 12.75l6 6 9-13.5',
  trophy: 'M16.5 18.75h-9m9 0a3 3 0 013 3h-15a3 3 0 013-3m9 0v-3.375c0-.621-.503-1.125-1.125-1.125h-.871M7.5 18.75v-3.375c0-.621.504-1.125 1.125-1.125h.872m5.007 0H9.497m5.007 0a7.454 7.454 0 01-.982-3.172M9.497 14.25a7.454 7.454 0 00.981-3.172M5.25 4.236c-.982.143-1.954.317-2.916.52A6.003 6.003 0 007.73 9.728M5.25 4.236V4.5c0 2.108.966 3.99 2.48 5.228M5.25 4.236V2.721C7.456 2.41 9.71 2.25 12 2.25c2.291 0 4.545.16 6.75.47v1.516M7.73 9.728a6.726 6.726 0 002.748 1.35m8.272-6.842V4.5c0 2.108-.966 3.99-2.48 5.228m2.48-5.492a46.32 46.32 0 012.916.52 6.003 6.003 0 01-5.395 4.972m0 0a6.726 6.726 0 01-2.749 1.35m0 0a6.772 6.772 0 01-3.044 0',
};

/** The four numbers, in funnel order. Class names are written out whole so Tailwind keeps them. */
const METRICS = {
  seen: {
    label: 'Seen', hint: 'times Whatnot showed it', icon: ICONS.eye,
    chip: 'bg-sky-50 text-sky-600 ring-sky-100 dark:bg-sky-600/15 dark:ring-sky-600/30',
    bar: 'bg-sky-600', edge: 'bg-sky-600', hover: 'hover:border-sky-200 dark:hover:border-sky-600/40',
    about: 'How many times Whatnot put the show in front of someone. A paid Boost or Promote shows up as a jump here.',
  },
  tapped: {
    label: 'Tapped in', hint: 'of the people who saw it', icon: ICONS.tap,
    chip: 'bg-violet-50 text-violet-500 ring-violet-100 dark:bg-violet-500/15 dark:ring-violet-500/30',
    bar: 'bg-violet-500', edge: 'bg-violet-500', hover: 'hover:border-violet-200 dark:hover:border-violet-500/40',
    about: 'The share of those who opened it. The thumbnail and title decide this.',
  },
  visitors: {
    label: 'Visitors', hint: 'different people came in', icon: ICONS.users,
    chip: 'bg-pink-50 text-pink-500 ring-pink-100 dark:bg-pink-500/15 dark:ring-pink-500/30',
    bar: 'bg-pink-500', edge: 'bg-pink-500', hover: 'hover:border-pink-200 dark:hover:border-pink-500/40',
    about: 'How many different people came in at any point during the show.',
  },
  peak: {
    label: 'Most at once', hint: 'watching at the same time', icon: ICONS.fire,
    chip: 'bg-orange-50 text-orange-600 ring-orange-100 dark:bg-orange-600/15 dark:ring-orange-600/30',
    bar: 'bg-orange-600', edge: 'bg-orange-600', hover: 'hover:border-orange-200 dark:hover:border-orange-600/40',
    about: 'The peak live count. Lots of visitors but a low peak means people are coming in and leaving.',
  },
} as const;
type MetricKey = keyof typeof METRICS;

function Chip({ metric, size = 'md' }: { metric: MetricKey; size?: 'sm' | 'md' }) {
  const m = METRICS[metric];
  return (
    <span className={`inline-flex items-center justify-center flex-shrink-0 rounded-lg ring-1 ${m.chip} ${size === 'sm' ? 'w-6 h-6' : 'w-8 h-8'}`}>
      <Icon d={m.icon} className={size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
    </span>
  );
}

/** Grows in from zero, then glides to new values. */
function Bar({ value, className, delay = 0 }: { value: number; className: string; delay?: number }) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    let inner = 0;
    const outer = requestAnimationFrame(() => { inner = requestAnimationFrame(() => setWidth(value)); });
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner); };
  }, [value]);
  return (
    <div
      className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ${EASE} ${className}`}
      style={{ width: `${Math.max(0, Math.min(100, width))}%`, transitionDelay: `${delay}ms` }}
    />
  );
}

/** "▲ 18%" against the usual; within 3% reads as about the same. Tap rate moves in points. */
function Versus({ now, usual, points, fmt }: { now: number | null; usual: number | null; points?: boolean; fmt: (n: number) => string }) {
  if (now === null || usual === null || usual <= 0) return <span className="text-slate-400">No earlier shows to compare</span>;
  const change = points ? now - usual : ((now - usual) / usual) * 100;
  const flat = points ? Math.abs(change) < 0.5 : Math.abs(change) < 3;
  const label = points ? `${Math.abs(change).toFixed(1)} pts` : `${Math.round(Math.abs(change))}%`;
  const pill = flat
    ? { cls: 'bg-slate-100 text-slate-600 dark:bg-slate-700/60 dark:text-slate-300', text: '≈ same' }
    : change > 0
      ? { cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400', text: `▲ ${label}` }
      : { cls: 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400', text: `▼ ${label}` };
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${pill.cls}`}>{pill.text}</span>
      <span className="text-slate-400">usual {fmt(usual)}</span>
    </span>
  );
}

function Avatar({ name }: { name: string }) {
  return (
    <span className="inline-flex items-center justify-center w-6 h-6 rounded-full flex-shrink-0 bg-slate-100 dark:bg-slate-700 text-[10px] font-black text-slate-600 dark:text-slate-200 ring-1 ring-slate-200 dark:ring-slate-600">
      {initials(name)}
    </span>
  );
}

function Card({ icon, title, aside, children }: { icon: string | string[]; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl border border-slate-100 dark:border-slate-700 bg-white dark:bg-slate-800/60 overflow-hidden">
      <div className="px-4 py-3 flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-slate-100 dark:border-slate-700">
        <span className="text-slate-400"><Icon d={icon} /></span>
        <p className="text-xs font-black text-slate-800 dark:text-slate-100 whitespace-nowrap">{title}</p>
        {aside && <span className="text-[11px] text-slate-400 sm:ml-auto">{aside}</span>}
      </div>
      {children}
    </div>
  );
}

// ─── The date's shows ──────────────────────────────────────────────────────

function ShowFunnel({ show, usual }: { show: ViewerShow; usual: ViewerAverage | null }) {
  const tiles: { key: MetricKey; value: string; now: number | null; was: number | null; fmt: (n: number) => string; points?: boolean }[] = [
    { key: 'seen', value: int(show.impressions), now: show.impressions, was: usual?.impressions ?? null, fmt: int },
    { key: 'tapped', value: pct(show.tapRate), now: show.tapRate, was: usual?.tapRate ?? null, fmt: n => pct(n), points: true },
    { key: 'visitors', value: int(show.visitors), now: show.visitors, was: usual?.visitors ?? null, fmt: int },
    { key: 'peak', value: int(show.peak), now: show.peak, was: usual?.peak ?? null, fmt: int },
  ];
  return (
    <div className="animate-slide-up">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mb-3 text-xs text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 dark:bg-red-500/10 px-2.5 py-1 font-black text-red-600 dark:text-red-400 tracking-wide">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
          LIVE {timeFmt.format(new Date(show.startAt))}
        </span>
        <span>{dur(show.minutes)}</span>
        {show.host && (
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
            <Avatar name={show.host} />{show.host}
          </span>
        )}
        <span className="font-semibold text-slate-700 dark:text-slate-200">{usd(show.sales)} sales</span>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {tiles.map((t, i) => {
          const m = METRICS[t.key];
          const top = Math.max(t.now ?? 0, t.was ?? 0) || 1;
          return (
            <div
              key={t.key}
              className={`group relative rounded-2xl border border-slate-100 dark:border-slate-700 bg-white dark:bg-slate-900/40 p-4 min-w-0
                transition-all duration-300 ${EASE} hover:-translate-y-0.5 hover:shadow-lg hover:shadow-slate-200/70 dark:hover:shadow-black/30 ${m.hover}`}
            >
              <span className={`absolute inset-x-4 top-0 h-[3px] rounded-b-full ${m.edge} opacity-60 transition-opacity duration-300 group-hover:opacity-100`} />
              {i > 0 && (
                <span className="hidden lg:flex absolute -left-[18px] top-1/2 -translate-y-1/2 z-10 w-6 h-6 items-center justify-center rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 text-slate-400 shadow-sm">
                  <Icon d={ICONS.chevron} className="w-3 h-3" />
                </span>
              )}
              <div className="flex items-center gap-2">
                <Chip metric={t.key} />
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{m.label}</p>
                  <p className="text-[11px] text-slate-400 leading-tight">{m.hint}</p>
                </div>
              </div>
              <p className="text-[28px] font-black text-slate-900 dark:text-white tabular-nums leading-none mt-3">{t.value}</p>

              {/* This show against the usual: the fill is this show, the tick is the usual. */}
              <div className="relative h-1.5 mt-3 rounded-full bg-slate-100 dark:bg-slate-700/60">
                <Bar value={((t.now ?? 0) / top) * 100} className={m.bar} delay={i * 60} />
                {t.was !== null && (
                  <span
                    className={`absolute -top-1 w-0.5 h-3.5 rounded-full bg-slate-500 dark:bg-slate-300 transition-[left] duration-700 ${EASE}`}
                    style={{ left: `calc(${(t.was / top) * 100}% - 1px)` }}
                    title={`Usual: ${t.fmt(t.was)}`}
                  />
                )}
              </div>
              <p className="text-[11px] mt-2"><Versus now={t.now} usual={t.was} points={t.points} fmt={t.fmt} /></p>
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 bg-gradient-to-r from-pink-50 to-orange-50 dark:from-pink-500/10 dark:to-orange-500/10 text-xs text-slate-600 dark:text-slate-300">
        <span className="mt-px text-orange-600"><Icon d={ICONS.users} /></span>
        <span>
          <strong className="text-slate-900 dark:text-white">{int(show.visitors)}</strong> people came in, and at most{' '}
          <strong className="text-slate-900 dark:text-white">{int(show.peak)}</strong> were watching at the same time.
        </span>
      </div>
    </div>
  );
}

// ─── Averages ──────────────────────────────────────────────────────────────

function AverageRows({ rows, iconOf, hintOf }: {
  rows: ViewerAverage[];
  iconOf: (r: ViewerAverage) => ReactNode;
  hintOf?: (key: string) => string | undefined;
}) {
  // One show is an anecdote: only groups with a few behind them compete.
  const solid = rows.filter(r => r.shows > 1);
  const top = solid.length > 1 ? solid.reduce((a, b) => (b.peak > a.peak ? b : a)) : null;
  const most = Math.max(1, ...rows.map(r => r.peak));
  return (
    <div className="overflow-x-auto">
      <table className={TABLE}>
        <thead>
          <tr className={HEAD_ROW}>
            <th className="py-2 px-4 text-left font-bold"></th>
            <th className="py-2 px-3 text-right font-bold">Shows</th>
            <th className="py-2 px-3 text-right font-bold">Seen</th>
            <th className="py-2 px-3 text-right font-bold">Tapped in</th>
            <th className="py-2 px-3 text-right font-bold">Visitors</th>
            <th className="py-2 px-4 text-right font-bold">Most at once</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => {
            const thin = r.shows < 2;
            const value = thin ? 'text-slate-400 dark:text-slate-500' : 'text-slate-700 dark:text-slate-300';
            return (
              <tr key={r.key} className={`border-t border-slate-100 dark:border-slate-700 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-700/30 ${top === r ? 'bg-orange-50/40 dark:bg-orange-500/5' : ''}`}>
                <td className="py-2.5 px-4 whitespace-nowrap">
                  <span className="inline-flex items-center gap-2">
                    {iconOf(r)}
                    <span className={`font-bold ${r.key ? 'text-slate-900 dark:text-white' : 'italic text-slate-400'}`}>{r.label}</span>
                    {hintOf?.(r.key) && <span className="text-[11px] text-slate-400">{hintOf(r.key)}</span>}
                    {thin && <span className="text-[10px] text-slate-400" title="Only one show — too few to compare">· 1 show</span>}
                  </span>
                </td>
                <td className={`py-2.5 px-3 text-right tabular-nums ${value}`}>{r.shows}</td>
                <td className={`py-2.5 px-3 text-right tabular-nums ${value}`}>{int(r.impressions)}</td>
                <td className={`py-2.5 px-3 text-right tabular-nums ${value}`}>{pct(r.tapRate)}</td>
                <td className={`py-2.5 px-3 text-right tabular-nums ${value}`}>{int(r.visitors)}</td>
                <td className="py-2.5 px-4">
                  <div className="flex items-center justify-end gap-2.5 whitespace-nowrap">
                    {top === r && (
                      <span className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold bg-orange-50 dark:bg-orange-500/10 text-slate-700 dark:text-slate-200 ring-1 ring-orange-100 dark:ring-orange-500/20">
                        <span className="text-orange-600"><Icon d={ICONS.fire} className="w-3 h-3" /></span>Most viewers
                      </span>
                    )}
                    <div className="relative w-16 h-1.5 rounded-full bg-slate-100 dark:bg-slate-700/60 hidden sm:block">
                      <Bar value={(r.peak / most) * 100} className={thin ? 'bg-orange-600/40' : 'bg-orange-600'} />
                    </div>
                    <span className={`w-8 text-right tabular-nums font-black ${thin ? 'text-slate-400 dark:text-slate-500' : 'text-slate-900 dark:text-white'}`}>{int(r.peak)}</span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const SLOT_ICONS: Record<string, string> = { morning: ICONS.sunrise, afternoon: ICONS.sun, evening: ICONS.moon };

// ─── Section ───────────────────────────────────────────────────────────────

export default function ViewersSection({ date, channel, isHost, openable, onPick }: {
  date: string;
  channel: Channel;
  isHost: boolean;
  /** Dates the page has sheet rows for, so a click can open them. */
  openable: Set<string>;
  onPick: (date: string) => void;
}) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const isMain = channel === 'stackbargains';
  const started = useRef(false);

  // The server answers with what it has and tops up from Whatnot behind the
  // scenes; keep asking while it does, so fresh numbers glide in.
  useEffect(() => {
    if (!isMain || started.current) return;
    started.current = true;
    let polls = 0, sawRefresh = false, timer: ReturnType<typeof setTimeout> | undefined;
    const get = () => fetch('/api/whatnot/viewers', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => {
        const refreshing = !!d.refreshing && polls < MAX_POLLS;
        sawRefresh ||= refreshing;
        setLoad({ status: 'ready', shows: d.shows ?? [], connected: !!d.connected, refreshing, updated: sawRefresh && !refreshing, note: d.note });
        if (refreshing) { polls++; timer = setTimeout(get, POLL_MS); }
      })
      .catch(() => setLoad(prev => (prev.status === 'ready' ? { ...prev, refreshing: false } : { status: 'error' })));
    get();
    return () => clearTimeout(timer);
  }, [isMain]);

  const shows = load.status === 'ready' ? load.shows : [];
  const from = addDays(date, -(WINDOW_DAYS - 1));
  const windowShows = useMemo(() => shows.filter(s => s.date >= from && s.date <= date), [shows, from, date]);
  const dayShows = useMemo(() => windowShows.filter(s => s.date === date).sort((a, b) => a.startAt.localeCompare(b.startAt)), [windowShows, date]);
  const usual = useMemo(() => {
    const others = windowShows.filter(s => s.date !== date);
    return others.length ? averageOf(others) : null;
  }, [windowShows, date]);
  const bySlot = useMemo(() => averagesBy(windowShows, SLOTS, slotOf), [windowShows]);
  const byHost = useMemo(() => {
    const hosts = Array.from(new Set(windowShows.map(s => s.host ?? '')));
    return averagesBy(windowShows, hosts.map(h => ({ key: h, label: h || 'Host not matched' })), s => s.host ?? '')
      .sort((a, b) => Number(b.shows > 1) - Number(a.shows > 1) || b.peak - a.peak);
  }, [windowShows]);
  const bestPeak = windowShows.reduce((m, s) => Math.max(m, s.peak), 0);

  function pick(d: string) {
    onPick(d);
    // The cards above change height with the date; bring this back into view.
    setTimeout(() => document.getElementById('viewers')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }

  const status = load.status !== 'ready' ? null : load.refreshing ? (
    <span className="inline-flex items-center gap-2 rounded-full bg-white/80 dark:bg-slate-900/60 ring-1 ring-sky-100 dark:ring-sky-600/30 px-2.5 py-1 text-[11px] font-bold text-slate-600 dark:text-slate-300">
      <span className="relative flex w-2 h-2">
        <span className="absolute inline-flex w-full h-full rounded-full bg-sky-500 opacity-75 animate-ping" />
        <span className="relative inline-flex w-2 h-2 rounded-full bg-sky-600" />
      </span>
      Updating from Whatnot
    </span>
  ) : load.updated ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/80 dark:bg-slate-900/60 ring-1 ring-emerald-100 dark:ring-emerald-500/20 px-2.5 py-1 text-[11px] font-bold text-slate-600 dark:text-slate-300 animate-fade-in">
      <span className="text-emerald-600 dark:text-emerald-400"><Icon d={ICONS.check} className="w-3.5 h-3.5" /></span>
      Up to date
    </span>
  ) : null;

  return (
    <div id="viewers" className="mt-6 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden scroll-mt-4">
      <div className="px-5 py-4 flex items-center gap-3 flex-wrap border-b border-slate-100 dark:border-slate-700 bg-gradient-to-r from-sky-50 via-violet-50 to-orange-50 dark:from-sky-600/10 dark:via-violet-500/10 dark:to-orange-600/10">
        <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-white dark:bg-slate-900/60 shadow-sm ring-1 ring-slate-200/70 dark:ring-slate-700 text-orange-600">
          <Icon d={ICONS.eye} className="w-5 h-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-black text-slate-900 dark:text-white">Viewers</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Whatnot&apos;s numbers for each show · compared with the {WINDOW_DAYS} days up to this date
          </p>
        </div>
        {status}
      </div>

      {!isMain ? (
        <p className="px-5 py-6 text-sm text-slate-500 dark:text-slate-400">
          Viewer numbers come from Whatnot and are only connected for Stack Bargains so far.
        </p>
      ) : load.status === 'loading' ? (
        <div className="p-5 grid grid-cols-2 lg:grid-cols-4 gap-3" aria-label="Loading viewer numbers">
          {[0, 1, 2, 3].map(i => (
            <div key={i} className="h-36 rounded-2xl bg-slate-100 dark:bg-slate-700/40 animate-pulse" style={{ animationDelay: `${i * 120}ms` }} />
          ))}
        </div>
      ) : load.status === 'error' ? (
        <p className="px-5 py-6 text-sm text-rose-600 dark:text-rose-400">Couldn&apos;t load viewer numbers. Refresh the page to try again.</p>
      ) : !load.connected && shows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-500 dark:text-slate-400">Whatnot isn&apos;t connected, so there are no viewer numbers yet.</p>
      ) : windowShows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-500 dark:text-slate-400">
          {load.refreshing ? 'Getting the numbers from Whatnot…' : `No Whatnot numbers in the ${WINDOW_DAYS} days up to this date.`}
        </p>
      ) : (
        <div className="p-5 space-y-6">
          {load.note && <p className="text-xs text-amber-600 dark:text-amber-400 font-semibold">{load.note}</p>}

          {/* This date */}
          <div key={date} className="space-y-6">
            {dayShows.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400 animate-fade-in">
                No Whatnot numbers for {dayLabel(date)} yet. They show up a little after a show ends.
              </p>
            ) : dayShows.map(s => <ShowFunnel key={s.showId} show={s} usual={usual} />)}
          </div>

          {/* Averages */}
          {/* Side by side only where both tables fit whole; otherwise their last column scrolls out of sight. */}
          <div className={`grid gap-4 ${!isHost && byHost.length > 1 ? '2xl:grid-cols-2' : ''}`}>
            <Card icon={ICONS.clock} title="By start time" aside="average per show">
              <AverageRows
                rows={bySlot}
                hintOf={k => SLOTS.find(x => x.key === k)?.hint}
                iconOf={r => <span className="text-slate-400"><Icon d={SLOT_ICONS[r.key]} /></span>}
              />
            </Card>
            {!isHost && byHost.length > 1 && (
              <Card icon={ICONS.users} title="By host" aside="average per show">
                <AverageRows rows={byHost} iconOf={r => (r.key ? <Avatar name={r.key} /> : <span className="w-6" />)} />
              </Card>
            )}
          </div>

          {/* Every show */}
          <Card icon={ICONS.list} title="Every show" aside={<>{windowShows.length} in {WINDOW_DAYS} days · tap one to open that date</>}>
            <div className="overflow-x-auto">
              <table className={TABLE}>
                <thead>
                  <tr className={HEAD_ROW}>
                    <th className="py-2 pl-4 pr-3 text-left font-bold">Date</th>
                    <th className="py-2 px-3 text-left font-bold">Went live</th>
                    <th className="py-2 px-3 text-left font-bold">Host</th>
                    <th className="py-2 px-3 text-right font-bold">Length</th>
                    <th className="py-2 px-3 text-right font-bold"><span className="inline-flex items-center gap-1.5"><Chip metric="seen" size="sm" />Seen</span></th>
                    <th className="py-2 px-3 text-right font-bold"><span className="inline-flex items-center gap-1.5"><Chip metric="tapped" size="sm" />Tapped in</span></th>
                    <th className="py-2 px-3 text-right font-bold"><span className="inline-flex items-center gap-1.5"><Chip metric="visitors" size="sm" />Visitors</span></th>
                    <th className="py-2 px-3 text-right font-bold"><span className="inline-flex items-center gap-1.5"><Chip metric="peak" size="sm" />Most at once</span></th>
                    <th className="py-2 px-3 text-right font-bold">Shares</th>
                    <th className="py-2 px-3 text-right font-bold">Giveaways</th>
                    <th className="py-2 px-3 text-right font-bold">Sales</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody>
                  {windowShows.map(s => {
                    const here = s.date === date;
                    const canOpen = !here && openable.has(s.date);
                    const best = s.peak === bestPeak && windowShows.length > 1;
                    return (
                      <tr
                        key={s.showId}
                        onClick={canOpen ? () => pick(s.date) : undefined}
                        title={canOpen ? `Open ${dayLabel(s.date)}` : s.title}
                        className={`group border-t border-slate-100 dark:border-slate-700 whitespace-nowrap transition-colors duration-150 ${
                          here
                            ? 'bg-amber-50/80 dark:bg-amber-500/10 shadow-[inset_3px_0_0_0_rgb(245_158_11)]'
                            : canOpen ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/30 hover:shadow-[inset_3px_0_0_0_rgb(203_213_225)]' : ''
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-3 font-bold text-slate-800 dark:text-slate-200">{dayLabel(s.date)}</td>
                        <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400 tabular-nums">{timeFmt.format(new Date(s.startAt))}</td>
                        <td className="py-2.5 px-3">
                          {s.host ? (
                            <span className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300"><Avatar name={s.host} />{s.host}</span>
                          ) : <span className="text-slate-400 italic">not matched</span>}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-500">{dur(s.minutes)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{int(s.impressions)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{pct(s.tapRate)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{int(s.visitors)}</td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center justify-end gap-2.5">
                            {best && (
                              <span className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold bg-orange-50 dark:bg-orange-500/10 text-slate-700 dark:text-slate-200 ring-1 ring-orange-100 dark:ring-orange-500/20">
                                <span className="text-orange-600"><Icon d={ICONS.trophy} className="w-3 h-3" /></span>Best
                              </span>
                            )}
                            <div className="relative w-14 h-1.5 rounded-full bg-slate-100 dark:bg-slate-700/60">
                              <Bar value={(s.peak / (bestPeak || 1)) * 100} className="bg-orange-600" />
                            </div>
                            <span className="w-8 text-right tabular-nums font-black text-slate-900 dark:text-white">{int(s.peak)}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-500">{int(s.shares)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-500">{int(s.giveaways)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-slate-700 dark:text-slate-300">{usd(s.sales)}</td>
                        <td className="pr-3 text-slate-300 dark:text-slate-600">
                          {canOpen && (
                            <span className={`inline-block opacity-0 -translate-x-1 transition-all duration-200 ${EASE} group-hover:opacity-100 group-hover:translate-x-0 group-hover:text-slate-500`}>
                              <Icon d={ICONS.chevron} className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          {/* How to read it */}
          <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {(Object.keys(METRICS) as MetricKey[]).map(k => (
              <div key={k} className="flex items-start gap-2.5 rounded-xl px-3 py-2.5 bg-slate-50 dark:bg-slate-900/30">
                <Chip metric={k} size="sm" />
                <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  <strong className="text-slate-800 dark:text-slate-200">{METRICS[k].label}.</strong> {METRICS[k].about}
                </p>
              </div>
            ))}
          </div>
          <div className="flex items-start gap-2.5 rounded-xl px-3.5 py-3 ring-1 ring-sky-100 dark:ring-sky-600/30 bg-sky-50/60 dark:bg-sky-600/10 text-xs text-slate-600 dark:text-slate-300">
            <span className="mt-px text-sky-600"><Icon d={ICONS.bulb} /></span>
            <span>
              <strong className="text-slate-900 dark:text-white">Tried a paid Boost?</strong> Open that date: Seen should jump
              above usual. If Most at once doesn&apos;t rise with it, people came in but didn&apos;t stay.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
