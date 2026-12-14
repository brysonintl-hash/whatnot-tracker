'use client';

// ─── Viewers ───────────────────────────────────────────────────────────────
//
// Whatnot's after-show numbers for the date being looked at, against the
// shows before it: is the show not being seen, not being tapped, or are
// people coming in and leaving? Then which start times and hosts hold the
// most people at once, and every show in the window.

import { useEffect, useMemo, useState } from 'react';
import type { Channel } from '@/lib/sampleData';
import { BUSINESS_TZ } from '@/lib/hostDay';
import {
  averageOf, averagesBy, slotOf, SLOTS,
  type ViewerAverage, type ViewerShow,
} from '@/lib/whatnot/viewers';

/** The averages and the table reach this far back from the date being looked at. */
const WINDOW_DAYS = 28;

type Load =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; shows: ViewerShow[]; connected: boolean; note?: string };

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

/** "▲ 18% vs usual 90"; within 3% reads as about usual. Tap rate moves in points. */
function Versus({ now, usual, points, fmt }: { now: number | null; usual: number | null; points?: boolean; fmt: (n: number) => string }) {
  if (now === null || usual === null || usual <= 0) return <span className="text-slate-400">—</span>;
  const change = points ? now - usual : ((now - usual) / usual) * 100;
  const flat = points ? Math.abs(change) < 0.5 : Math.abs(change) < 3;
  const label = points ? `${Math.abs(change).toFixed(1)} pts` : `${Math.round(Math.abs(change))}%`;
  return (
    <span className="whitespace-nowrap">
      {flat ? (
        <span className="text-slate-500 dark:text-slate-400 font-semibold">≈</span>
      ) : change > 0 ? (
        <span className="text-emerald-600 dark:text-emerald-400 font-bold">▲ {label} vs</span>
      ) : (
        <span className="text-rose-600 dark:text-rose-400 font-bold">▼ {label} vs</span>
      )}
      <span className="text-slate-400"> usual {fmt(usual)}</span>
    </span>
  );
}

function ShowFunnel({ show, usual }: { show: ViewerShow; usual: ViewerAverage | null }) {
  const tiles = [
    { label: 'Seen', hint: 'times Whatnot showed it', value: int(show.impressions), now: show.impressions, was: usual?.impressions ?? null, fmt: int },
    { label: 'Tapped in', hint: 'of the people who saw it', value: pct(show.tapRate), now: show.tapRate, was: usual?.tapRate ?? null, fmt: (n: number) => pct(n), points: true },
    { label: 'Visitors', hint: 'different people came in', value: int(show.visitors), now: show.visitors, was: usual?.visitors ?? null, fmt: int },
    { label: 'Most at once', hint: 'watching at the same time', value: int(show.peak), now: show.peak, was: usual?.peak ?? null, fmt: int },
  ];
  return (
    <div>
      <p className="text-xs text-slate-500 dark:text-slate-400 mb-2.5">
        <span className="font-bold text-slate-700 dark:text-slate-200">Live {timeFmt.format(new Date(show.startAt))}</span>
        {' · '}{dur(show.minutes)}
        {show.host && <> · {show.host}</>}
        {' · '}{usd(show.sales)} sales
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {tiles.map((t, i) => (
          <div key={t.label} className="relative rounded-xl border border-slate-100 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/30 px-4 py-3 min-w-0">
            {i > 0 && (
              <svg className="hidden sm:block absolute -left-[13px] top-1/2 -translate-y-1/2 w-3 h-3 text-slate-300 dark:text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M9 5l7 7-7 7" />
              </svg>
            )}
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{t.label}</p>
            <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums leading-tight mt-0.5">{t.value}</p>
            <p className="text-[11px] text-slate-400 leading-snug">{t.hint}</p>
            <p className="text-[11px] mt-1.5"><Versus now={t.now} usual={t.was} points={t.points} fmt={t.fmt} /></p>
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-500 dark:text-slate-400 mt-2.5">
        {int(show.visitors)} people came in, and at most {int(show.peak)} were watching at the same time.
      </p>
    </div>
  );
}

function AverageTable({ title, rows, hintOf }: { title: string; rows: ViewerAverage[]; hintOf?: (key: string) => string | undefined }) {
  // One show is an anecdote: only groups with a few behind them compete.
  const solid = rows.filter(r => r.shows > 1);
  const top = solid.length > 1 ? solid.reduce((a, b) => (b.peak > a.peak ? b : a)) : null;
  return (
    <div className="min-w-0">
      <p className="text-xs font-black text-slate-700 dark:text-slate-200 mb-2">{title}</p>
      <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-700">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-slate-50 dark:bg-slate-700/30 text-[10px] font-bold uppercase tracking-wide text-slate-400">
              <th className="py-2 px-3 text-left"></th>
              <th className="py-2 px-3 text-right">Shows</th>
              <th className="py-2 px-3 text-right whitespace-nowrap">Seen</th>
              <th className="py-2 px-3 text-right whitespace-nowrap">Tapped in</th>
              <th className="py-2 px-3 text-right">Visitors</th>
              <th className="py-2 px-3 text-right whitespace-nowrap">Most at once</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key} className="border-t border-slate-100 dark:border-slate-700">
                <td className="py-2 px-3 whitespace-nowrap">
                  <span className="font-bold text-slate-900 dark:text-white">{r.label}</span>
                  {hintOf?.(r.key) && <span className="text-[11px] text-slate-400 ml-1.5">{hintOf(r.key)}</span>}
                </td>
                <td className="py-2 px-3 text-right tabular-nums text-slate-500">{r.shows}</td>
                <td className="py-2 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{int(r.impressions)}</td>
                <td className="py-2 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{pct(r.tapRate)}</td>
                <td className="py-2 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{int(r.visitors)}</td>
                <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">
                  {top === r && (
                    <span className="mr-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">Most viewers</span>
                  )}
                  <span className="font-black text-slate-900 dark:text-white">{int(r.peak)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-slate-400 mt-1">Averages per show.</p>
    </div>
  );
}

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

  useEffect(() => {
    if (!isMain || load.status === 'ready') return;
    fetch('/api/whatnot/viewers', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => setLoad({ status: 'ready', shows: d.shows ?? [], connected: !!d.connected, note: d.note }))
      .catch(() => setLoad({ status: 'error' }));
  }, [isMain]); // eslint-disable-line react-hooks/exhaustive-deps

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
      .sort((a, b) => b.peak - a.peak);
  }, [windowShows]);
  const bestPeak = windowShows.reduce((m, s) => Math.max(m, s.peak), 0);

  function pick(d: string) {
    onPick(d);
    // The cards above change height with the date; bring this back into view.
    setTimeout(() => document.getElementById('viewers')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }

  return (
    <div id="viewers" className="mt-6 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden scroll-mt-4">
      <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-700">
        <p className="text-sm font-black text-slate-900 dark:text-white">Viewers</p>
        <p className="text-xs text-slate-400 mt-0.5">
          Whatnot&apos;s numbers for each show, ready a little after it ends · compared with the {WINDOW_DAYS} days up to this date
        </p>
      </div>

      {!isMain ? (
        <p className="px-5 py-6 text-sm text-slate-500 dark:text-slate-400">
          Viewer numbers come from Whatnot and are only connected for Stack Bargains so far.
        </p>
      ) : load.status === 'loading' ? (
        <p className="px-5 py-6 text-sm text-slate-400">Loading viewer numbers…</p>
      ) : load.status === 'error' ? (
        <p className="px-5 py-6 text-sm text-rose-600 dark:text-rose-400">Couldn&apos;t load viewer numbers. Refresh the page to try again.</p>
      ) : !load.connected && shows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-500 dark:text-slate-400">Whatnot isn&apos;t connected, so there are no viewer numbers yet.</p>
      ) : windowShows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-500 dark:text-slate-400">No Whatnot numbers in the {WINDOW_DAYS} days up to this date.</p>
      ) : (
        <div className="p-5 space-y-6">
          {load.note && <p className="text-xs text-amber-600 dark:text-amber-400 font-semibold">{load.note}</p>}

          {/* This date */}
          <div className="space-y-5">
            {dayShows.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                No Whatnot numbers for {dayLabel(date)} yet. They show up a little after a show ends.
              </p>
            ) : dayShows.map(s => <ShowFunnel key={s.showId} show={s} usual={usual} />)}
          </div>

          {/* Averages */}
          <div className={`grid gap-5 ${!isHost && byHost.length > 1 ? 'lg:grid-cols-2' : ''}`}>
            <AverageTable title="By start time" rows={bySlot} hintOf={k => SLOTS.find(x => x.key === k)?.hint} />
            {!isHost && byHost.length > 1 && <AverageTable title="By host" rows={byHost} />}
          </div>

          {/* Every show */}
          <div className="min-w-0">
            <p className="text-xs font-black text-slate-700 dark:text-slate-200 mb-2">
              Every show <span className="font-semibold text-slate-400">· {windowShows.length} in {WINDOW_DAYS} days · tap one to open that date</span>
            </p>
            <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-700">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-700/30 text-[10px] font-bold uppercase tracking-wide text-slate-400 whitespace-nowrap">
                    <th className="py-2 px-3 text-left">Date</th>
                    <th className="py-2 px-3 text-left">Went live</th>
                    <th className="py-2 px-3 text-left">Host</th>
                    <th className="py-2 px-3 text-right">Length</th>
                    <th className="py-2 px-3 text-right">Seen</th>
                    <th className="py-2 px-3 text-right">Tapped in</th>
                    <th className="py-2 px-3 text-right">Visitors</th>
                    <th className="py-2 px-3 text-right">Most at once</th>
                    <th className="py-2 px-3 text-right">Shares</th>
                    <th className="py-2 px-3 text-right">Giveaways</th>
                    <th className="py-2 px-3 text-right">Sales</th>
                  </tr>
                </thead>
                <tbody>
                  {windowShows.map(s => {
                    const here = s.date === date;
                    const canOpen = !here && openable.has(s.date);
                    return (
                      <tr
                        key={s.showId}
                        onClick={canOpen ? () => pick(s.date) : undefined}
                        title={canOpen ? `Open ${dayLabel(s.date)}` : s.title}
                        className={`border-t border-slate-100 dark:border-slate-700 whitespace-nowrap ${
                          here ? 'bg-amber-50/70 dark:bg-amber-900/15' : canOpen ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/30' : ''
                        }`}
                      >
                        <td className="py-2 px-3 font-semibold text-slate-700 dark:text-slate-300">{dayLabel(s.date)}</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400 tabular-nums">{timeFmt.format(new Date(s.startAt))}</td>
                        <td className={`py-2 px-3 ${s.host ? 'text-slate-700 dark:text-slate-300' : 'text-slate-400 italic'}`}>{s.host ?? 'not matched'}</td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-500">{dur(s.minutes)}</td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{int(s.impressions)}</td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{pct(s.tapRate)}</td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{int(s.visitors)}</td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {s.peak === bestPeak && windowShows.length > 1 && (
                            <span className="mr-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">Best</span>
                          )}
                          <span className="font-black text-slate-900 dark:text-white">{int(s.peak)}</span>
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-500">{int(s.shares)}</td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-500">{int(s.giveaways)}</td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{usd(s.sales)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            <strong className="text-slate-500 dark:text-slate-300">Seen</strong> is how many times Whatnot put the show in front of someone;
            a paid Boost or Promote shows up as a jump here. <strong className="text-slate-500 dark:text-slate-300">Tapped in</strong> is the
            share of those who opened it — the thumbnail and title decide this. <strong className="text-slate-500 dark:text-slate-300">Visitors</strong> is
            how many different people came in, and <strong className="text-slate-500 dark:text-slate-300">Most at once</strong> is the peak live
            count. Lots of visitors but a low peak means people are coming in and leaving.
          </p>
        </div>
      )}
    </div>
  );
}
