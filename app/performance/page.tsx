'use client';

import { useEffect, useState, useMemo, useRef, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import Sidebar from '@/components/Sidebar';
import { useTheme } from '@/lib/useTheme';
import type { Role } from '@/lib/types';
import { PAY_TIERS, getPayTier, resolvePayTier, MARGIN_GATE_PCT, MARGIN_GATE_FROM_PROFIT, LONG_STREAM_RULE, longStreamMultiplier } from '@/lib/payTiers';
import { isVoided, CHANNELS, channelLabel, channelOf, type Channel } from '@/lib/sampleData';
import { BUSINESS_TZ, parseTimestamp, parseDurationStr, MAX_GAP_MS } from '@/lib/hostDay';
import { buildTrendSeries, TREND_WINDOWS, type TrendPoint, type TrendOrder, type TrendMetric } from '@/lib/trends';
import { Line } from 'react-chartjs-2';
import ViewersSection from './viewers';
import { Chart as ChartJS, CategoryScale, LinearScale, LineElement, PointElement, Filler, Tooltip, Legend } from 'chart.js';

ChartJS.register(CategoryScale, LinearScale, LineElement, PointElement, Filler, Tooltip, Legend);

type Session = { username: string; role: Role; name: string; hostName?: string | null };
type Order = {
  tab: string; orderId: string; buyer: string; modelNum: string; productName: string;
  qty: number; sold: number; cost: number; earn: number; profit: number; margin: number;
  timestamp: string; host: string; livestream: number; status?: string; channel?: Channel;
};

/** Remembers which channel this browser last looked at. */
const CHANNEL_KEY = 'performance.channel';

const HOST_COLORS = ['#F59E0B', '#DC2626', '#3B82F6', '#10B981', '#8B5CF6', '#EC4899', '#F97316'];

// ─── Trend strip ────────────────────────────────────────────────────────────

/** One chart per headline tile, so the strip reads left-to-right like the tiles. */
const TREND_PANELS: { metric: TrendMetric; title: string; money: boolean }[] = [
  { metric: 'sales', title: 'Est. Sales/hr', money: true },
  { metric: 'orders', title: 'Est. Orders/hr', money: false },
  { metric: 'aov', title: 'AOV', money: true },
];

function TrendChart({ series, money, isDark }: { series: TrendPoint[]; money: boolean; isDark: boolean }) {
  const grid = isDark ? 'rgba(148,163,184,0.15)' : 'rgba(100,116,139,0.15)';
  const tick = isDark ? '#94A3B8' : '#64748B';
  const unit = money ? '' : ' orders/hr';

  return (
    <Line
      data={{
        labels: series.map(pt => fmtTs(pt.ts)),
        datasets: [{
          data: series.map(pt => Math.round(pt.value * 10) / 10),
          borderColor: '#34D399',
          backgroundColor: 'rgba(52,211,153,0.14)',
          borderWidth: 2,
          fill: true,
          tension: 0.35,
          pointRadius: 0,
          pointHoverRadius: 4,
        }],
      }}
      options={{
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: c => `${money ? '$' : ''}${(c.parsed.y ?? 0).toLocaleString('en-US')}${unit}`,
            },
          },
        },
        scales: {
          y: {
            beginAtZero: true,
            grid: { color: grid },
            ticks: {
              color: tick, font: { size: 9 }, maxTicksLimit: 5,
              callback: v => (money ? `$${Number(v).toLocaleString('en-US')}` : String(v)),
            },
          },
          x: {
            grid: { color: grid },
            ticks: { color: tick, font: { size: 9 }, maxTicksLimit: 4, maxRotation: 0, autoSkip: true },
          },
        },
      }}
    />
  );
}

/**
 * The swipeable trend strip inside a host card: one panel per headline tile,
 * scrolled left/right, sharing one pace-window toggle.
 *
 * Each panel's "Entire Show" line ends exactly on the tile above it, since
 * both run off the same gap-capped duration.
 *
 * Viewers and Followers aren't here because nothing in the WN sheet can feed
 * them — it records orders only, with no viewer or session columns.
 */
function ShowTrendStrip({ hs, dayOrders }: { hs: HostStat; dayOrders: Order[] }) {
  const [windowKey, setWindowKey] = useState('show');
  const [panelIdx, setPanelIdx] = useState(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const isDark = useTheme();

  const trendOrders = useMemo<TrendOrder[]>(() => {
    return dayOrders
      .filter(o => o.host === hs.host && (o.livestream || 1) === hs.livestream && !isVoided(o))
      .map(o => ({ ts: parseTimestamp(o.timestamp), sold: o.sold }))
      .filter((o): o is TrendOrder => o.ts !== null)
      .sort((a, b) => a.ts - b.ts);
  }, [dayOrders, hs.host, hs.livestream]);

  const minutes = TREND_WINDOWS.find(w => w.key === windowKey)?.minutes ?? null;
  const seriesByPanel = useMemo(
    () => TREND_PANELS.map(p => buildTrendSeries(trendOrders, p.metric, minutes)),
    [trendOrders, minutes],
  );

  // Track which panel is centred so the dots and heading stay in step.
  function onScroll() {
    const el = scrollerRef.current;
    if (!el) return;
    const idx = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
    if (idx !== panelIdx) setPanelIdx(Math.min(TREND_PANELS.length - 1, Math.max(0, idx)));
  }

  function goTo(i: number) {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  }

  if (trendOrders.length < 2) return null;

  return (
    <div className="border-b border-slate-100 dark:border-slate-700 px-4 py-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
          {TREND_PANELS[panelIdx].title} over the show
        </p>
        <div className="flex bg-slate-100 dark:bg-slate-700 rounded-lg p-0.5 gap-0.5 flex-shrink-0">
          {TREND_WINDOWS.map(w => (
            <button
              key={w.key}
              onClick={() => setWindowKey(w.key)}
              className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition-all ${
                windowKey === w.key
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      <div className="relative">
        <div
          ref={scrollerRef}
          onScroll={onScroll}
          /* No padding here: panels are w-full, so any padding would make
             clientWidth differ from a panel's width and every snap would land
             a few pixels off, letting the next chart's axis bleed in. */
          className="flex overflow-x-auto snap-x snap-mandatory scroll-smooth
                     [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {TREND_PANELS.map((panel, i) => (
            <div key={panel.metric} className="snap-start shrink-0 w-full h-[140px]">
              <TrendChart series={seriesByPanel[i]} money={panel.money} isDark={isDark} />
            </div>
          ))}
        </div>

        {/* Arrows for mouse users; the strip itself swipes on touch. */}
        <button
          onClick={() => goTo(Math.max(0, panelIdx - 1))}
          disabled={panelIdx === 0}
          aria-label="Previous trend"
          className="absolute left-0 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-600 shadow flex items-center justify-center disabled:opacity-0 transition-opacity"
        >
          <svg className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" /></svg>
        </button>
        <button
          onClick={() => goTo(Math.min(TREND_PANELS.length - 1, panelIdx + 1))}
          disabled={panelIdx === TREND_PANELS.length - 1}
          aria-label="Next trend"
          className="absolute right-0 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-600 shadow flex items-center justify-center disabled:opacity-0 transition-opacity"
        >
          <svg className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" /></svg>
        </button>
      </div>

      <div className="flex items-center justify-center gap-1.5 mt-2">
        {TREND_PANELS.map((panel, i) => (
          <button
            key={panel.metric}
            onClick={() => goTo(i)}
            aria-label={panel.title}
            className={`h-1.5 rounded-full transition-all ${
              i === panelIdx ? 'w-5 bg-slate-400 dark:bg-slate-400' : 'w-1.5 bg-slate-200 dark:bg-slate-600'
            }`}
          />
        ))}
      </div>
    </div>
  );
}

// ─── Show pace tiles ────────────────────────────────────────────────────────

/**
 * The ⓘ next to a pace tile's label.
 *
 * The bubble is positioned against the tile (PaceTile is the `relative`
 * ancestor), not against this icon — anchored to the icon it overflowed the
 * tile's edge and the card's `overflow-hidden` sliced the text off. Spanning
 * left-4 to right-4 keeps it inside the tile wherever the icon happens to sit.
 */
function InfoTip({ text }: { text: string }) {
  return (
    <span className="inline-flex group/tip align-middle">
      <svg
        className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 cursor-help"
        fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" strokeWidth={2} />
        <path strokeLinecap="round" strokeWidth={2.5} d="M12 11v5M12 7.5v.01" />
      </svg>
      <span className="sr-only">{text}</span>
      <span
        className="absolute left-4 right-4 top-8 z-20 pointer-events-none
                   invisible group-hover/tip:visible opacity-0 group-hover/tip:opacity-100 transition-opacity duration-150"
      >
        <span className="block bg-slate-900 text-white text-[11px] leading-snug rounded-lg shadow-xl px-3 py-2">
          {text}
        </span>
      </span>
    </span>
  );
}

/** How far back the "vs your average" benchmark looks — Whatnot uses 28 days. */
const BENCHMARK_DAYS = 28;

const BENCHMARK_TIP = `Benchmark with your recent shows: how this show compares to your own average across your last ${BENCHMARK_DAYS} days of shows.`;

/** "-61% vs your average", or a plain note when there's no history to compare against. */
function PaceDelta({ value, baseline }: { value: number | null; baseline: number | null }) {
  if (value === null || baseline === null || baseline <= 0) {
    return (
      <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">
        No shows in the last {BENCHMARK_DAYS} days
      </p>
    );
  }
  const pct = Math.round(((value - baseline) / baseline) * 100);
  const tone = pct > 0 ? 'text-emerald-600 dark:text-emerald-400'
    : pct < 0 ? 'text-orange-500 dark:text-orange-400'
    : 'text-slate-400';
  return (
    <p className="text-[11px] mt-0.5 truncate">
      <span className={`font-bold ${tone}`}>{pct > 0 ? '+' : ''}{pct}%</span>
      <span className="text-slate-400 dark:text-slate-500"> vs </span>
      <span className="text-slate-400 dark:text-slate-500 underline decoration-dotted underline-offset-2" title={BENCHMARK_TIP}>
        your average
      </span>
    </p>
  );
}

function PaceTile({ label, tip, value, delta, valueClass }: {
  label: string; tip: string; value: string; delta?: ReactNode; valueClass?: string;
}) {
  return (
    <div className="relative min-w-0 px-4 py-3">
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{label}</span>
        <InfoTip text={tip} />
      </div>
      <p className={`text-xl font-black leading-tight mt-0.5 truncate ${valueClass ?? 'text-slate-900 dark:text-white'}`}>
        {value}
      </p>
      {delta}
    </div>
  );
}

/**
 * The headline numbers, mirroring what Whatnot shows hosts in-app: the show's
 * running totals, then the pace numbers underneath.
 *
 * "Estimated" is Whatnot's own framing: these extrapolate the show's pace so
 * far out to a full hour, so a 20-minute show reports what it would do if it
 * kept going at that rate.
 */
function ShowPaceGrid({ hs, baseline }: { hs: HostStat; baseline?: HostBaseline }) {
  const salesPerHour  = hs.durationHours > 0 ? hs.totalSales  / hs.durationHours : null;
  const ordersPerHour = hs.durationHours > 0 ? hs.totalOrders / hs.durationHours : null;
  const aov           = hs.paidOrders > 0 ? hs.paidSales / hs.paidOrders : null;

  return (
    <div className="border-b border-slate-100 dark:border-slate-700">
      {/* Show totals */}
      <div className="grid grid-cols-2 divide-x divide-slate-100 dark:divide-slate-700 bg-slate-50/60 dark:bg-slate-700/20">
        <PaceTile
          label="Sales"
          tip="Total sales in this show. Failed and cancelled orders are left out."
          value={`$${Math.round(hs.totalSales).toLocaleString('en-US')}`}
          valueClass="text-emerald-600 dark:text-emerald-400"
        />
        <PaceTile
          label="Orders"
          tip="Orders placed in this show. Failed and cancelled orders are left out."
          value={hs.totalOrders.toLocaleString('en-US')}
        />
      </div>

      {/* Pace */}
      <div className="grid grid-cols-2 divide-x divide-slate-100 dark:divide-slate-700 border-t border-slate-100 dark:border-slate-700">
        <PaceTile
          label="Est. Sales/hr"
          tip="Estimated sales for a full hour, based on your show's average sales pace so far."
          value={salesPerHour !== null ? `$${Math.round(salesPerHour).toLocaleString('en-US')}` : '—'}
          delta={<PaceDelta value={salesPerHour} baseline={baseline?.salesPerHour ?? null} />}
        />
        <PaceTile
          label="Est. Orders/hr"
          tip="Estimated orders for a full hour, based on your show's average order pace so far."
          value={ordersPerHour !== null ? String(Math.round(ordersPerHour)) : '—'}
          delta={<PaceDelta value={ordersPerHour} baseline={baseline?.ordersPerHour ?? null} />}
        />
      </div>
      <div className="border-t border-slate-100 dark:border-slate-700">
        <PaceTile
          label="AOV"
          tip="Average spend per order in this show, excluding giveaways."
          value={aov !== null ? `$${Math.round(aov).toLocaleString('en-US')}` : '—'}
          delta={<PaceDelta value={aov} baseline={baseline?.aov ?? null} />}
        />
      </div>
    </div>
  );
}

function parseTabDate(tab: string): Date {
  const parts = tab.split('/');
  if (parts.length !== 3) return new Date(0);
  const [m, d, y] = parts.map(Number);
  return new Date(2000 + y, m - 1, d);
}

// "5/29/26" -> "2026-05-29"
function tabToISO(tab: string): string {
  const parts = tab.split('/');
  if (parts.length !== 3) return '';
  const [m, d, y] = parts.map(Number);
  return `${2000 + y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// "2026-05-29" -> "5/29/26"
function isoToTab(iso: string): string {
  const parts = iso.split('-').map(Number);
  if (parts.length !== 3) return '';
  const [y, m, d] = parts;
  return `${m}/${d}/${y - 2000}`;
}

// "2026-05-29" -> "May 29, 2026"
function isoToDisplay(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

function fmtMoney(n: number) {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtTs(ts: number): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TZ, hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(ts)).replace(/ /g, ' ');
}

function fmtTimeRange(startTs: number | null, endTs: number | null): string {
  if (!startTs || !endTs) return '';
  const s = fmtTs(startTs); const e = fmtTs(endTs);
  // If both end in same AM/PM, drop AM/PM from start
  const sAmpm = s.slice(-2); const eAmpm = e.slice(-2);
  const sTime = sAmpm === eAmpm ? s.slice(0, -3) : s;
  return `${sTime} – ${e}`;
}

// â"€â"€â"€ Host Pay Rate Tiers â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

// â"€â"€â"€ PDF Report Generator â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€
function buildPDFHtml(
  date: string,
  hostStats: HostStat[],
) {
  const dateLabel = isoToDisplay(date) || date;
  const now = new Date().toLocaleString('en-US');

  const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const hostRows = hostStats.map(hs => {
    const pph      = hs.durationHours > 0 ? hs.totalProfit / hs.durationHours : null;
    const tier     = getPayTier(pph, hs.overallMargin);
    const payColor = tier?.color ?? '#94a3b8';
    return `<tr>
      <td><strong>${hs.host}</strong></td>
      <td>$${fmt(hs.totalSales)}</td>
      <td>$${fmt(hs.totalProfit)}</td>
      <td>${hs.overallMargin.toFixed(1)}%</td>
      <td>${hs.durationHours > 0 ? fmtDuration(hs.durationHours) : '—'}</td>
      <td>${pph !== null ? `$${fmt(pph)}/hr` : '—'}</td>
      <td style="font-weight:900;color:${payColor}">${tier ? tier.payLabel : '—'}</td>
      <td style="font-weight:900;color:${payColor}">${tier ? `$${fmt(tier.pay * hs.durationHours)}` : '—'}</td>
    </tr>`;
  }).join('');

  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<title>Stack Bargains — Performance Report — ${dateLabel}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#1e293b;padding:40px;font-size:13px;line-height:1.5;background:#fff}
h1{font-size:24px;font-weight:900;color:#0f172a;letter-spacing:-0.5px}
.sub{font-size:12px;color:#64748b;margin-top:4px}
h2{font-size:12px;font-weight:900;color:#64748b;margin:28px 0 10px;text-transform:uppercase;letter-spacing:.08em;border-bottom:2px solid #e2e8f0;padding-bottom:6px}
table{width:100%;border-collapse:collapse;margin-bottom:8px}
th{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b;padding:7px 10px;text-align:left;border-bottom:2px solid #e2e8f0;background:#f8fafc;white-space:nowrap}
td{padding:8px 10px;border-bottom:1px solid #f1f5f9;font-size:13px;vertical-align:middle}
.tier-chips{display:flex;gap:10px;flex-wrap:wrap;margin-top:4px}
.chip{display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:8px;border:1px solid #e2e8f0}
.chip-pay{font-weight:900;font-size:18px}
.chip-range{font-size:11px;color:#64748b}
.footer{margin-top:40px;font-size:11px;color:#94a3b8;text-align:center;border-top:1px solid #e2e8f0;padding-top:14px}
@media print{@page{margin:16mm}body{padding:0}}
</style></head><body>
<h1>Stack Bargains</h1>
<p class="sub">Performance Report &nbsp;·&nbsp; ${dateLabel} &nbsp;·&nbsp; Exported ${now}</p>

<h2>Host Performance</h2>
<table><thead><tr>
  <th>Host</th><th>Total Sales</th><th>Gross Profit</th><th>Margin</th>
  <th>Duration</th><th>Profit / Hour</th><th>Pay Rate</th><th>Estimated Pay</th>
</tr></thead><tbody>${hostRows}</tbody></table>

<h2>Pay Rate Scale</h2>
<div class="tier-chips">
  <div class="chip"><span class="chip-pay" style="color:#10B981">$30/hr</span><span class="chip-range">$500+ profit / hr</span></div>
  <div class="chip"><span class="chip-pay" style="color:#F59E0B">$25/hr</span><span class="chip-range">$400–$499 profit / hr</span></div>
  <div class="chip"><span class="chip-pay" style="color:#3B82F6">$20/hr</span><span class="chip-range">$300–$399 profit / hr</span></div>
</div>

<p class="footer">Stack Bargains &nbsp;·&nbsp; Confidential &nbsp;·&nbsp; ${new Date().toLocaleDateString('en-US',{weekday:'long',year:'numeric',month:'long',day:'numeric'})}</p>
<script>window.onload=function(){window.print();}</script>
</body></html>`;
}

function fmtDuration(hours: number): string {
  if (hours <= 0) return '—';
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

type HostStat = {
  host: string;
  livestream: number;
  colorIdx: number;
  /** Every item that went up in the show — paid, failed or cancelled. */
  itemsRan: number;
  /** How many of those were failed/cancelled, and so excluded from the money figures. */
  voidedCount: number;
  totalSales: number;
  totalProfit: number;
  totalOrders: number;
  totalUnits: number;
  /** Orders that actually cost the buyer something — giveaways ($0) excluded, for AOV. */
  paidOrders: number;
  paidSales: number;
  overallMargin: number;
  durationHours: number;
  startTs: number | null;
  endTs: number | null;
};

/**
 * A host's own running average across their OTHER shows, for the "vs your
 * average" deltas on the pace tiles.
 */
type HostBaseline = {
  salesPerHour: number | null;
  ordersPerHour: number | null;
  aov: number | null;
  /** How many past shows the average is built from — 1 is a weak comparison. */
  shows: number;
};

function computeHostStats(orders: Order[]): HostStat[] {
  let colorIdx = 0;
  const hostColorMap: Record<string, number> = {};

  const map: Record<string, {
    host: string; livestream: number;
    sales: number; profit: number; orders: number; units: number;
    paidOrders: number; paidSales: number;
    ran: number; voided: number;
    timestamps: number[];
    durStr: number | null;
    colorIdx: number;
  }> = {};

  orders.forEach(o => {
    const h = o.host;
    if (!h) return;
    const ls = o.livestream || 1;
    const key = `${h}|${ls}`;

    if (!(h in hostColorMap)) hostColorMap[h] = colorIdx++;
    if (!map[key]) {
      map[key] = { host: h, livestream: ls, sales: 0, profit: 0, orders: 0, units: 0, paidOrders: 0, paidSales: 0, ran: 0, voided: 0, timestamps: [], durStr: null, colorIdx: hostColorMap[h] };
    }

    // Every row is an item that ran in the show, whether or not it paid out.
    map[key].ran++;
    if (isVoided(o)) {
      map[key].voided++;
    } else {
      map[key].sales += o.sold;
      map[key].profit += o.profit;
      map[key].orders++;
      map[key].units += o.qty;
      // Giveaways go out at $0; averaging them in would drag AOV toward zero.
      if (o.sold > 0) {
        map[key].paidOrders++;
        map[key].paidSales += o.sold;
      }
    }

    const ts = parseTimestamp(o.timestamp);
    if (ts !== null) {
      map[key].timestamps.push(ts);
    } else {
      const dur = parseDurationStr(o.timestamp);
      if (dur !== null && (map[key].durStr === null || dur > map[key].durStr!)) {
        map[key].durStr = dur;
      }
    }
  });

  return Object.values(map)
    .map(d => {
      let durationFromTs = 0;
      if (d.timestamps.length >= 2) {
        const sorted = [...d.timestamps].sort((a, b) => a - b);
        for (let i = 1; i < sorted.length; i++) {
          const gap = sorted[i] - sorted[i - 1];
          if (gap <= MAX_GAP_MS) durationFromTs += gap;
        }
        durationFromTs /= 3600000;
      }
      const durationHours = durationFromTs > 0 ? durationFromTs : (d.durStr ?? 0);
      const overallMargin = d.sales > 0 ? (d.profit / d.sales) * 100 : 0;
      const sorted = d.timestamps.length >= 2 ? [...d.timestamps].sort((a, b) => a - b) : d.timestamps;
      return {
        host: d.host,
        livestream: d.livestream,
        colorIdx: d.colorIdx,
        itemsRan: d.ran,
        voidedCount: d.voided,
        totalSales: d.sales,
        totalProfit: d.profit,
        totalOrders: d.orders,
        totalUnits: d.units,
        paidOrders: d.paidOrders,
        paidSales: d.paidSales,
        overallMargin,
        durationHours,
        startTs: sorted.length > 0 ? sorted[0] : null,
        endTs: sorted.length > 0 ? sorted[sorted.length - 1] : null,
      };
    })
    .sort((a, b) => a.host.localeCompare(b.host) || a.livestream - b.livestream);
}

// â"€â"€â"€ Pay Tier Board â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

type TierEntry = HostStat & { pph: number; tierNum: number };



// Gradient config per rank position (1-indexed) — controls the card header background only
const RANK_STYLES = [
  { gradFrom: '#7C1D0A', gradTo: '#C2410C' },    // rank 1
  { gradFrom: '#B45309', gradTo: '#EA580C' },    // rank 2
  { gradFrom: '#92400E', gradTo: '#D97706' },    // rank 3
  { gradFrom: '#1E3A5F', gradTo: '#2563EB' },    // rank 4
  { gradFrom: '#1E293B', gradTo: '#475569' },    // rank 5+
];
function getRankStyle(rank: number) {
  return RANK_STYLES[Math.min(rank - 1, RANK_STYLES.length - 1)];
}

const CROWN_PATH = 'M2.5 19h19v2h-19zm19.57-9.36c-.21-.8-1.04-1.28-1.84-1.06L14 10l-3.45-6.89c-.34-.68-1.15-.95-1.83-.61-.28.14-.51.37-.64.64L4.89 10 .78 8.58A1.5 1.5 0 00.04 10.8l3 9h18l3-9a1.5 1.5 0 00-2-1.16z';

// Crown color reflects the host's pay tier for the day, not their sales-rank
// position — each tier carries its own crown color in lib/payTiers.
function TierCrownIcon({ tierNum }: { tierNum?: number }) {
  const colorClass = PAY_TIERS.find(t => t.num === tierNum)?.crown ?? 'text-white/30';
  return (
    <svg className={`w-8 h-8 ${colorClass}`} fill="currentColor" viewBox="0 0 24 24">
      <path d={CROWN_PATH} />
    </svg>
  );
}

function PayTierBoard({ hostStats }: { hostStats: HostStat[] }) {
  const tieredEntries: TierEntry[] = hostStats
    .filter(hs => hs.durationHours > 0)
    .flatMap(hs => {
      const pph = hs.totalProfit / hs.durationHours;
      const tier = getPayTier(pph, hs.overallMargin);
      if (!tier) return [] as TierEntry[];
      return [{ ...hs, pph, tierNum: tier.num }];
    });

  if (tieredEntries.length === 0) return null;

  return (
    <div className="mb-6">
      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500 mb-3">Pay Tier Ranking</p>
      <div className="space-y-2.5">
        {PAY_TIERS.map(cfg => {
          const hosts = tieredEntries.filter(e => e.tierNum === cfg.num);
          if (hosts.length === 0) return null;
          return (
            <div
              key={cfg.num}
              className="relative rounded-2xl overflow-hidden px-5 py-4 flex items-center justify-between gap-4 shadow-lg"
              style={{ background: `linear-gradient(135deg, ${cfg.gradFrom} 0%, ${cfg.gradTo} 100%)` }}
            >
              <span
                className="absolute top-3 left-4 text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md"
                style={{ background: 'rgba(0,0,0,0.25)', color: 'rgba(255,255,255,0.85)' }}
              >
                Tier {cfg.num}
              </span>
              <div className="pt-5 min-w-0">
                <p className="text-xl font-black text-white leading-tight truncate">
                  {hosts.map(h => h.host).join(', ')}
                </p>
                <p className="text-xs mt-1" style={{ color: 'rgba(255,255,255,0.65)' }}>
                  {cfg.payLabel}&nbsp;·&nbsp;{hosts.map(h => `$${Math.round(h.pph)}/hr`).join(' · ')} profit/hr
                </p>
              </div>
              <div className="flex -space-x-3 flex-shrink-0">
                {hosts.map((h, i) => (
                  <div
                    key={h.host + h.livestream}
                    className="w-14 h-14 rounded-full flex items-center justify-center text-white font-black text-xl flex-shrink-0"
                    style={{
                      backgroundColor: cfg.avatarBg,
                      boxShadow: `0 0 0 4px ${cfg.avatarRing}, 0 8px 20px rgba(0,0,0,0.35)`,
                      zIndex: hosts.length - i,
                    }}
                  >
                    {(h.host[0] ?? '?').toUpperCase()}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// â"€â"€â"€ Tier History Dashboard â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

function TierHistorySection({ allOrders, myName }: { allOrders: Order[]; myName: string | null }) {
  const [open, setOpen] = useState(false);

  const showDates = useMemo(() => {
    const tabs = Array.from(new Set(allOrders.map(o => o.tab).filter(Boolean)));
    return tabs
      .sort((a, b) => parseTabDate(b).getTime() - parseTabDate(a).getTime())
      .slice(0, 10);
  }, [allOrders]);

  const allHosts = useMemo(() => {
    const hosts = Array.from(new Set(allOrders.map(o => o.host).filter(Boolean))) as string[];
    // `myName` is the linked sheet host name for a host account, null for
    // staff who see everyone. Exact match only — see visibleHostStats.
    if (myName === null) return hosts.sort();
    const mn = myName.trim().toLowerCase();
    if (!mn) return [];
    return hosts.filter(h => h.trim().toLowerCase() === mn).sort();
  }, [allOrders, myName]);

  const historyMap = useMemo(() => {
    const result: Record<string, Record<string, { tierNum: number; pph: number } | null>> = {};
    showDates.forEach(tab => {
      const dateOrders = allOrders.filter(o => o.tab === tab);
      const stats = computeHostStats(dateOrders);
      result[tab] = {};
      stats.forEach(hs => {
        const pph = hs.durationHours > 0 ? hs.totalProfit / hs.durationHours : null;
        const tier = getPayTier(pph, hs.overallMargin);
        if (tier && pph !== null) {
          const tierNum = tier.num;
          const existing = result[tab][hs.host];
          if (!existing || tierNum < existing.tierNum) {
            result[tab][hs.host] = { tierNum, pph };
          }
        } else if (!(hs.host in result[tab])) {
          result[tab][hs.host] = null;
        }
      });
    });
    return result;
  }, [allOrders, showDates]);

  if (showDates.length < 2 || allHosts.length === 0) return null;

  const tierBadge = (entry: { tierNum: number; pph: number } | null | undefined) => {
    if (!entry) return <span className="text-slate-300 dark:text-slate-600 text-xs">—</span>;
    const badge = PAY_TIERS.find(t => t.num === entry.tierNum)?.badge ?? 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300';
    return (
      <span className={`inline-block text-[10px] font-black px-2 py-0.5 rounded-full ${badge}`}>
        T{entry.tierNum}
      </span>
    );
  };

  const shortDate = (tab: string) => {
    const iso = tabToISO(tab);
    if (!iso) return tab;
    const [, m, d] = iso.split('-').map(Number);
    return `${m}/${d}`;
  };

  return (
    <div className="mt-6 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
      <button
        className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-700/30 transition-colors"
        onClick={() => setOpen(o => !o)}
      >
        <div>
          <p className="text-sm font-black text-slate-900 dark:text-white">Tier History</p>
          <p className="text-xs text-slate-400 mt-0.5">Last {showDates.length} shows · Best tier per date</p>
        </div>
        <svg className={`w-5 h-5 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {open && (
        <div className="border-t border-slate-100 dark:border-slate-700 overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-700/30 border-b border-slate-100 dark:border-slate-700">
                <th className="py-2.5 px-4 text-left text-[10px] font-bold uppercase tracking-wide text-slate-400 whitespace-nowrap">Host</th>
                {showDates.map(tab => (
                  <th key={tab} className="py-2.5 px-3 text-center text-[10px] font-bold text-slate-400 whitespace-nowrap">
                    {shortDate(tab)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {allHosts.map(host => (
                <tr key={host} className="border-b border-slate-50 dark:border-slate-700/50 hover:bg-slate-50/50 dark:hover:bg-slate-700/20">
                  <td className="py-3 px-4 text-sm font-bold text-slate-900 dark:text-white whitespace-nowrap">{host}</td>
                  {showDates.map(tab => (
                    <td key={tab} className="py-3 px-3 text-center">
                      {tierBadge(historyMap[tab]?.[host])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-5 py-3 border-t border-slate-50 dark:border-slate-700 flex flex-wrap gap-4 bg-slate-50/50 dark:bg-slate-800/60">
            {PAY_TIERS.map(cfg => (
              <div key={cfg.num} className="flex items-center gap-1.5">
                <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${cfg.badge}`}>T{cfg.num}</span>
                <span className="text-[10px] text-slate-400">{cfg.payLabel} · {cfg.range}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// â"€â"€â"€ Margin Analyzer â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

const MARGIN_TARGET = 30;

function MarginAnalyzer({ orders, date, brand = 'Stack Bargains' }: { orders: Order[]; date?: string; brand?: string }) {
  const [showTable, setShowTable] = useState(false);

  if (orders.length === 0) return null;

  const enriched = orders.map(o => {
    const margin         = o.sold > 0 ? (o.profit / o.sold) * 100 : 0;
    const costBack       = o.sold - o.profit;
    const suggestedPrice = costBack > 0 ? Math.ceil(costBack / (1 - MARGIN_TARGET / 100)) : Math.ceil(o.sold);
    const priceGap       = suggestedPrice - o.sold;
    const profitGap      = o.sold > 0 ? o.sold * (MARGIN_TARGET / 100) - o.profit : 0;
    return { ...o, margin, costBack, suggestedPrice, priceGap, profitGap };
  });

  const totalRevenue   = enriched.reduce((s, o) => s + o.sold, 0);
  const totalProfit    = enriched.reduce((s, o) => s + o.profit, 0);
  const overallMargin  = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;
  const belowTarget    = enriched.filter(o => o.margin < MARGIN_TARGET).sort((a, b) => a.margin - b.margin);

  // Group by product for top drags
  const productGroups: Record<string, typeof enriched> = {};
  belowTarget.forEach(o => {
    const key = o.productName || o.modelNum || 'Unknown Item';
    if (!productGroups[key]) productGroups[key] = [];
    productGroups[key].push(o);
  });
  const topDrags = Object.entries(productGroups)
    .map(([name, items]) => ({
      name,
      shortName: name.length > 50 ? name.slice(0, 50) + '…' : name,
      avgMargin:      items.reduce((s, i) => s + i.margin, 0) / items.length,
      totalProfitGap: items.reduce((s, i) => s + Math.max(0, i.profitGap), 0),
      count:          items.length,
      avgSold:        items.reduce((s, i) => s + i.sold, 0) / items.length,
      avgSuggested:   Math.ceil(items.reduce((s, i) => s + i.suggestedPrice, 0) / items.length),
      avgCost:        items.reduce((s, i) => s + i.cost, 0) / items.length,
      avgProfit:      items.reduce((s, i) => s + i.profit, 0) / items.length,
      losing:         items.some(i => i.profit < 0),
    }))
    .sort((a, b) => b.totalProfitGap - a.totalProfitGap)
    .slice(0, 3);

  const dateLabel = date ? isoToDisplay(date) : new Date().toLocaleDateString('en-US');

  function handleCSV() {
    const header = 'Item Name,Model #,Previous Selling Price ($),Minimum Starting Bid ($)';
    const rows = belowTarget.map(o => {
      const name  = (o.productName || '').replace(/"/g, '""');
      const model = (o.modelNum    || '').replace(/"/g, '""');
      return `"${name}","${model}",${o.sold.toFixed(2)},${o.suggestedPrice.toFixed(2)}`;
    });
    const csv  = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `pricing-changes-${date || 'today'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function handlePDF() {
    const tableRows = belowTarget.map(o => `
      <tr>
        <td>${(o.productName || '—').replace(/</g,'&lt;')}</td>
        <td>${(o.modelNum    || '—').replace(/</g,'&lt;')}</td>
        <td class="num">$${o.sold.toFixed(2)}</td>
        <td class="num green">$${o.suggestedPrice.toFixed(2)}</td>
        <td class="num ${o.profit < 0 ? 'red' : 'dim'}">${o.profit < 0 ? '−' : '+'}$${Math.abs(o.profit).toFixed(2)}</td>
        <td class="num dim">${(o.margin).toFixed(1)}%</td>
      </tr>`).join('');
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<title>Pricing Action — ${dateLabel}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#1e293b;padding:36px;font-size:13px;line-height:1.5}
h1{font-size:22px;font-weight:900;color:#0f172a;letter-spacing:-0.4px}
.sub{font-size:11px;color:#64748b;margin-top:4px;margin-bottom:24px}
.goal{display:inline-block;margin-top:6px;padding:4px 12px;background:#fef3c7;border:1px solid #fde68a;border-radius:6px;font-size:11px;font-weight:700;color:#92400e}
h2{font-size:11px;font-weight:700;color:#64748b;margin:0 0 10px;text-transform:uppercase;letter-spacing:.07em;border-bottom:2px solid #e2e8f0;padding-bottom:5px}
table{width:100%;border-collapse:collapse}
th{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b;padding:7px 10px;text-align:left;border-bottom:2px solid #e2e8f0;background:#f8fafc;white-space:nowrap}
th.num,td.num{text-align:right}
td{padding:8px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;vertical-align:middle;max-width:320px;word-break:break-word}
.green{color:#059669;font-weight:900}
.red{color:#dc2626;font-weight:700}
.dim{color:#94a3b8}
.footer{margin-top:32px;font-size:10px;color:#94a3b8;text-align:center;border-top:1px solid #e2e8f0;padding-top:12px}
@media print{@page{margin:14mm}body{padding:0}}
</style></head><body>
<h1>${brand} — Pricing Action List</h1>
<p class="sub">${dateLabel} &nbsp;·&nbsp; ${belowTarget.length} items need a higher starting bid &nbsp;·&nbsp; Exported ${new Date().toLocaleString('en-US')}</p>
<p class="goal">Goal: 30% profit margin per item</p>
<br/>
<h2>Items to Reprice</h2>
<table><thead><tr>
  <th>Item Name</th><th>Model #</th>
  <th class="num">Previous Selling Price</th>
  <th class="num">Minimum Starting Bid</th>
  <th class="num">Current Profit</th>
  <th class="num">Margin</th>
</tr></thead><tbody>${tableRows}</tbody></table>
<p class="footer">Stack Bargains &nbsp;·&nbsp; Confidential &nbsp;·&nbsp; ${new Date().toLocaleDateString('en-US',{weekday:'long',year:'numeric',month:'long',day:'numeric'})}</p>
<script>window.onload=function(){window.print();}</script>
</body></html>`;
    const win = window.open('', '_blank');
    if (!win) { alert('Please allow pop-ups to export PDF.'); return; }
    win.document.write(html);
    win.document.close();
  }

  // All good
  if (overallMargin >= MARGIN_TARGET && belowTarget.length === 0) return (
    <div className="mt-6 rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 border-2 border-emerald-200 dark:border-emerald-700 p-6 flex items-center gap-5">
      <div className="text-5xl">🎉</div>
      <div>
        <p className="text-xl font-black text-emerald-700 dark:text-emerald-400">You&apos;re doing great today!</p>
        <p className="text-sm text-emerald-600 dark:text-emerald-500 mt-1">
          All {orders.length} orders are making good profit. Keep it up!
        </p>
      </div>
    </div>
  );

  const onGoal = overallMargin >= MARGIN_TARGET;

  return (
    <div className="mt-6 space-y-4">

      {/* ── Profit goal ── */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6">
        <div className="flex items-start gap-4">
          <span className="text-3xl flex-shrink-0">🎯</span>
          <div className="flex-1">
            <p className="text-lg font-black leading-snug mb-1 text-slate-900 dark:text-white">Profit goal: {MARGIN_TARGET}% per item</p>
            {belowTarget.length > 0 && (
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {belowTarget.length} of {orders.length} items can start at a higher bid next time to reach the goal. The list below shows the starting bid for each.
              </p>
            )}
          </div>
        </div>

        <div className="mt-4">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-slate-500">Your profit margin today</span>
            <span className={`text-sm font-black ${onGoal ? 'text-emerald-600' : 'text-amber-600'}`}>
              {overallMargin.toFixed(0)}% <span className="text-xs font-normal text-slate-400">(goal: {MARGIN_TARGET}%)</span>
            </span>
          </div>
          <div className="relative w-full h-5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
            <div className={`h-full rounded-full ${onGoal ? 'bg-emerald-500' : 'bg-amber-500'}`}
              style={{ width: `${Math.min(100, Math.max(3, (overallMargin / 40) * 100))}%` }} />
            {/* Goal line */}
            <div className="absolute inset-y-0 w-0.5 bg-white/80" style={{ left: `${(MARGIN_TARGET / 40) * 100}%` }} />
          </div>
          <div className="relative h-4 text-[10px] text-slate-400 mt-1">
            <span className="absolute left-0">0%</span>
            <span className="absolute -translate-x-1/2 text-emerald-600 font-bold whitespace-nowrap" style={{ left: `${(MARGIN_TARGET / 40) * 100}%` }}>Goal {MARGIN_TARGET}%</span>
            <span className="absolute right-0">40%+</span>
          </div>
        </div>
      </div>

      {/* â"€â"€ Export bar â"€â"€ */}
      {belowTarget.length > 0 && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700">
          <div>
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
              Export full pricing action list
            </p>
            <p className="text-[10px] text-slate-400">{belowTarget.length} items · {dateLabel}</p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleCSV}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-700 rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
              CSV
            </button>
            <button
              onClick={handlePDF}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-700 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" /></svg>
              PDF / Print
            </button>
          </div>
        </div>
      )}

      {/* â"€â"€ Fix These Items â"€â"€ */}
      {topDrags.length > 0 && (
        <div className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 p-5">
          <p className="text-base font-black text-slate-900 dark:text-white mb-0.5">Items that need a higher price</p>
          <p className="text-xs text-slate-400 mb-1">These {topDrags.length} items have the most room to grow.</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-4 leading-relaxed">
            For each item below: look at <span className="font-bold text-slate-700 dark:text-slate-200">what you sold it for</span> vs <span className="font-bold text-slate-700 dark:text-slate-200">the profit</span>. Then use the <span className="font-bold text-emerald-600">green minimum price</span> as your starting bid next time.
          </p>
          <div className="space-y-4">
            {topDrags.map((d, i) => (
              <div key={i} className={`rounded-xl border-2 p-4 ${d.losing ? 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/10' : 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/10'}`}>
                {/* Item header */}
                <div className="flex items-start gap-3 mb-3">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-white font-black text-sm flex-shrink-0 mt-0.5 ${d.losing ? 'bg-red-500' : 'bg-amber-500'}`}>
                    {i + 1}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-black text-slate-900 dark:text-white leading-snug">{d.shortName}</p>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      {d.count > 1 && <p className="text-[11px] text-slate-400">Sold {d.count} times today</p>}
                      {d.losing
                        ? <span className="text-[10px] font-black px-2 py-0.5 bg-red-500 text-white rounded-full">BELOW COST</span>
                        : <span className="text-[10px] font-black px-2 py-0.5 bg-amber-400 text-white rounded-full">BELOW 30% GOAL</span>}
                    </div>
                  </div>
                </div>

                {/* What happened — the story */}
                <div className={`grid gap-2 mb-3 ${d.avgCost > 0 ? 'grid-cols-3' : 'grid-cols-2'}`}>
                  {d.avgCost > 0 && (
                    <div className="bg-white dark:bg-slate-700 rounded-lg p-2.5 border border-slate-100 dark:border-slate-600 text-center">
                      <p className="text-[10px] text-slate-400 mb-0.5">Your cost</p>
                      <p className="text-sm font-black text-slate-700 dark:text-slate-200">${fmtMoney(d.avgCost)}</p>
                    </div>
                  )}
                  <div className="bg-white dark:bg-slate-700 rounded-lg p-2.5 border border-slate-100 dark:border-slate-600 text-center">
                    <p className="text-[10px] text-slate-400 mb-0.5">Sold for</p>
                    <p className="text-sm font-black text-slate-700 dark:text-slate-200">${fmtMoney(d.avgSold)}</p>
                  </div>
                  <div className={`rounded-lg p-2.5 border text-center ${
                    d.avgProfit < 0
                      ? 'bg-red-100 dark:bg-red-900/30 border-red-200 dark:border-red-700'
                      : 'bg-amber-100 dark:bg-amber-900/30 border-amber-200 dark:border-amber-700'
                  }`}>
                    <p className={`text-[10px] font-bold mb-0.5 ${d.avgProfit < 0 ? 'text-red-500' : 'text-amber-600'}`}>
                      Profit
                    </p>
                    <p className={`text-sm font-black ${d.avgProfit < 0 ? 'text-red-600 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'}`}>
                      {d.avgProfit < 0 ? '−' : '+'}${fmtMoney(Math.abs(d.avgProfit))}
                    </p>
                  </div>
                </div>

                {/* What to do next */}
                <div className="bg-emerald-50 dark:bg-emerald-900/20 rounded-xl p-3.5 border border-emerald-200 dark:border-emerald-700">
                  <p className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 mb-2.5 uppercase tracking-wide">
                    Next time this item comes up — start bidding at:
                  </p>
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-2xl font-black text-emerald-700 dark:text-emerald-300">${fmtMoney(d.avgSuggested)}</p>
                      <p className="text-[10px] text-emerald-500 mt-0.5">minimum to hit 30% profit</p>
                    </div>
                    <div className="text-right bg-white dark:bg-emerald-900/30 rounded-lg px-3 py-2 border border-emerald-200 dark:border-emerald-700">
                      <p className="text-[10px] text-slate-400 dark:text-emerald-500">Extra you earn</p>
                      <p className="text-lg font-black text-emerald-600 dark:text-emerald-400">+${fmtMoney(d.totalProfitGap)}</p>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* â"€â"€ See All Bad Orders (collapsed) â"€â"€ */}
      {belowTarget.length > 0 && (
        <div className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
          <button
            onClick={() => setShowTable(s => !s)}
            className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors">
            <div>
              <p className="text-sm font-black text-slate-900 dark:text-white">
                See all {belowTarget.length} orders that need attention
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">Tap to {showTable ? 'hide' : 'show'} the full list — biggest gap first</p>
            </div>
            <svg className={`w-5 h-5 text-slate-400 transition-transform ${showTable ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>

          {showTable && (
            <div className="border-t border-slate-100 dark:border-slate-700">
              {/* Mobile-friendly card list instead of dense table */}
              <div className="divide-y divide-slate-100 dark:divide-slate-700">
                {belowTarget.map((o, i) => (
                  <div key={i} className={`px-5 py-3.5 ${o.profit < 0 ? 'bg-red-50/60 dark:bg-red-900/10' : ''}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-bold text-slate-800 dark:text-slate-200 leading-snug truncate">{o.productName || '—'}</p>
                        <p className="text-[10px] text-slate-400 mt-0.5">{o.buyer} {o.modelNum ? `· ${o.modelNum}` : ''}</p>
                      </div>
                      <div className="flex items-center gap-3 flex-shrink-0 text-right">
                        <div>
                          <p className="text-[9px] text-slate-400">Sold</p>
                          <p className="text-xs font-bold text-slate-700 dark:text-slate-300">${fmtMoney(o.sold)}</p>
                        </div>
                        <div>
                          <p className="text-[9px] text-slate-400">Profit</p>
                          <p className={`text-xs font-black ${o.profit < 0 ? 'text-red-500' : 'text-slate-600 dark:text-slate-300'}`}>
                            {o.profit < 0 ? '−' : '+'}${fmtMoney(Math.abs(o.profit))}
                          </p>
                        </div>
                        <div className="bg-emerald-50 dark:bg-emerald-900/20 rounded-lg px-2.5 py-1.5 border border-emerald-100 dark:border-emerald-800">
                          <p className="text-[9px] text-emerald-600 dark:text-emerald-400 font-bold">Set to</p>
                          <p className="text-xs font-black text-emerald-700 dark:text-emerald-300">${fmtMoney(o.suggestedPrice)}</p>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// â"€â"€â"€ Timekeeping types for Team Calendar â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

type TKEntry = {
  id: string; userId: string; username: string; name: string;
  role: string; clockIn: string; clockOut: string | null; note: string;
};

const ROLE_CLR: Record<string, string> = {
  admin: '#DC2626', manager: '#3B82F6', host: '#F59E0B',
  shipper: '#8B5CF6', employee: '#10B981',
};

function fmtTimeLocal(iso: string) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

function fmtWorked(clockIn: string, clockOut: string | null): string {
  if (!clockOut) return 'In progress';
  const h = (new Date(clockOut).getTime() - new Date(clockIn).getTime()) / 3600000;
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return `${hh}h ${String(mm).padStart(2, '0')}m`;
}

const MAX_STREAM_GAP_MS = 2 * 3600000;

function streamStats(orders: Order[], from: number, to: number) {
  const relevant = orders.filter(o => {
    if (!o.host) return false;
    const ts = parseTimestamp(o.timestamp);
    return ts !== null && ts >= from && ts <= to;
  });
  const groups: Record<string, number[]> = {};
  relevant.forEach(o => {
    const ts = parseTimestamp(o.timestamp);
    if (ts === null) return;
    const d = new Date(ts);
    const key = `${o.host}|${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (!groups[key]) groups[key] = [];
    groups[key].push(ts);
  });
  let totalMs = 0;
  for (const tss of Object.values(groups)) {
    const sorted = [...tss].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i] - sorted[i - 1];
      if (gap <= MAX_STREAM_GAP_MS) totalMs += gap;
    }
  }
  const totalH = totalMs / 3600000;
  const hh = Math.floor(totalH);
  const mm = Math.round((totalH - hh) * 60);
  return { streams: Object.keys(groups).length, hh, mm };
}

function TeamCalendar({ entries, orders }: { entries: TKEntry[]; orders: Order[] }) {
  const [calMonth, setCalMonth] = useState(() => {
    const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1);
  });
  const [hovered, setHovered] = useState<{ dateKey: string; x: number; y: number } | null>(null);
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');

  const byDate = useMemo(() => {
    const map: Record<string, TKEntry[]> = {};
    entries.forEach(e => {
      const d = new Date(e.clockIn);
      const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      if (!map[key]) map[key] = [];
      map[key].push(e);
    });
    return map;
  }, [entries]);

  const year = calMonth.getFullYear();
  const month = calMonth.getMonth();
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;

  const cells: (string | null)[] = [
    ...Array(firstDow).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) =>
      `${year}-${String(month+1).padStart(2,'0')}-${String(i+1).padStart(2,'0')}`
    ),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const hoveredEntries = hovered ? (byDate[hovered.dateKey] ?? []) : [];
  const totalDays = Object.keys(byDate).filter(k => k.startsWith(`${year}-${String(month+1).padStart(2,'0')}`)).length;

  const showStats = useMemo(() => [7, 30, 60, 90].map(days => {
    const from = Date.now() - days * 86400000;
    const { streams, hh, mm } = streamStats(orders, from, Date.now());
    return { days, streams, hh, mm };
  }), [orders]);

  const rangeFiltered = useMemo(() => {
    if (!rangeFrom || !rangeTo || rangeFrom > rangeTo) return null;
    const from = new Date(rangeFrom).getTime();
    const to = new Date(rangeTo + 'T23:59:59').getTime();
    return streamStats(orders, from, to);
  }, [orders, rangeFrom, rangeTo]);

  return (
    <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-sm p-5">
      {/* Stream stats */}
      <div className="grid grid-cols-4 gap-3 mb-4">
        {showStats.map(({ days, streams, hh, mm }) => (
          <div key={days} className="bg-slate-50 dark:bg-slate-700/40 rounded-xl p-3 text-center border border-slate-100 dark:border-slate-700">
            <p className="text-2xl font-black text-slate-900 dark:text-white">{streams}</p>
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">streams</p>
            <p className="text-[10px] text-slate-400">{hh}h {mm}m · {days}d</p>
          </div>
        ))}
      </div>

      {/* Date range filter */}
      <div className="flex flex-wrap items-center gap-2 mb-5 p-3 bg-slate-50 dark:bg-slate-700/30 rounded-xl border border-slate-100 dark:border-slate-700">
        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wide">Range</span>
        <input type="date" value={rangeFrom} onChange={e => setRangeFrom(e.target.value)}
          className="text-xs font-semibold border border-slate-200 dark:border-slate-600 rounded-lg px-2 py-1.5 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500" />
        <span className="text-slate-400 text-xs">→</span>
        <input type="date" value={rangeTo} onChange={e => setRangeTo(e.target.value)}
          className="text-xs font-semibold border border-slate-200 dark:border-slate-600 rounded-lg px-2 py-1.5 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500" />
        {(rangeFrom || rangeTo) && (
          <button onClick={() => { setRangeFrom(''); setRangeTo(''); }}
            className="text-[10px] text-slate-400 hover:text-red-500 font-bold px-2 py-1 rounded hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors">
            Clear
          </button>
        )}
        {rangeFiltered && (
          <>
            <div className="px-3 py-1 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800">
              <span className="text-sm font-black text-blue-600 dark:text-blue-400">{rangeFiltered.streams}</span>
              <span className="text-[10px] text-blue-500 ml-1">streams</span>
            </div>
            <div className="px-3 py-1 bg-violet-50 dark:bg-violet-900/20 rounded-lg border border-violet-200 dark:border-violet-800">
              <span className="text-sm font-black text-violet-600 dark:text-violet-400">{rangeFiltered.hh}h {rangeFiltered.mm}m</span>
              <span className="text-[10px] text-violet-500 ml-1">streamed</span>
            </div>
          </>
        )}
      </div>

      {/* Month nav */}
      <div className="flex items-center justify-between mb-5">
        <button onClick={() => setCalMonth(new Date(year, month - 1, 1))}
          className="p-2 rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
          <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
        </button>
        <div className="text-center">
          <h2 className="text-base font-black text-slate-900 dark:text-white">
            {calMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
          </h2>
          {totalDays > 0 && <p className="text-[10px] text-slate-400 mt-0.5">{totalDays} days with activity</p>}
        </div>
        <button onClick={() => setCalMonth(new Date(year, month + 1, 1))}
          className="p-2 rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
          <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
        </button>
      </div>

      {/* Day labels */}
      <div className="grid grid-cols-7 mb-2">
        {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d => (
          <div key={d} className="text-[10px] font-bold text-slate-400 uppercase tracking-widest text-center py-1">{d}</div>
        ))}
      </div>

      {/* Calendar grid */}
      <div className="grid grid-cols-7 gap-1.5">
        {cells.map((dateKey, i) => {
          if (!dateKey) return <div key={i} className="rounded-xl bg-slate-50 dark:bg-slate-700/20" style={{ minHeight: '80px' }} />;

          const dayNum = parseInt(dateKey.split('-')[2]);
          const dayEntries = byDate[dateKey] ?? [];
          const isToday = dateKey === todayKey;
          const hasStaff = dayEntries.length > 0;
          const uniqueStaff = Array.from(new Map(dayEntries.map(e => [e.userId, e])).values());
          const inRange = !!(rangeFrom && rangeTo && dateKey >= rangeFrom && dateKey <= rangeTo);

          return (
            <div
              key={dateKey}
              className={`rounded-xl p-2 border transition-all ${
                isToday
                  ? 'border-amber-400 bg-amber-50 dark:bg-amber-900/20'
                  : inRange && hasStaff
                  ? 'border-blue-400 dark:border-blue-500 bg-blue-50 dark:bg-blue-900/20 hover:shadow-md cursor-pointer'
                  : inRange
                  ? 'border-blue-200 dark:border-blue-800/50 bg-blue-50/40 dark:bg-blue-900/10'
                  : hasStaff
                  ? 'border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 hover:border-blue-400 hover:shadow-md cursor-pointer'
                  : 'border-slate-100 dark:border-slate-700/40 bg-slate-50/50 dark:bg-slate-800/40'
              }`}
              style={{ minHeight: '80px' }}
              onMouseEnter={hasStaff ? (e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const x = rect.right + 10 > window.innerWidth - 280 ? rect.left - 280 : rect.right + 10;
                setHovered({ dateKey, x, y: Math.min(rect.top, window.innerHeight - 320) });
              } : undefined}
              onMouseLeave={() => setHovered(null)}
            >
              <div className={`text-xs font-black mb-1.5 ${isToday ? 'text-amber-600 dark:text-amber-400' : 'text-slate-600 dark:text-slate-400'}`}>
                {isToday ? (
                  <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-amber-400 text-white text-[10px]">{dayNum}</span>
                ) : dayNum}
              </div>
              <div className="flex flex-wrap gap-0.5">
                {uniqueStaff.slice(0, 4).map(e => (
                  <div key={e.userId}
                    className="w-5 h-5 rounded-full flex items-center justify-center text-white text-[9px] font-black ring-1 ring-white dark:ring-slate-700"
                    style={{ backgroundColor: ROLE_CLR[e.role] ?? '#6B7280' }}>
                    {(e.name[0] ?? '?').toUpperCase()}
                  </div>
                ))}
                {uniqueStaff.length > 4 && (
                  <div className="w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-600 flex items-center justify-center text-[8px] font-bold text-slate-600 dark:text-slate-300">
                    +{uniqueStaff.length - 4}
                  </div>
                )}
              </div>
              {hasStaff && (
                <div className="mt-1.5 text-[9px] text-slate-400">
                  {dayEntries.length} session{dayEntries.length !== 1 ? 's' : ''}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-3 mt-4 pt-4 border-t border-slate-100 dark:border-slate-700">
        {Object.entries(ROLE_CLR).map(([role, color]) => (
          <div key={role} className="flex items-center gap-1.5">
            <div className="w-3 h-3 rounded-full" style={{ backgroundColor: color }} />
            <span className="text-[10px] text-slate-500 capitalize">{role}</span>
          </div>
        ))}
      </div>

      {/* Hover tooltip */}
      {hovered && hoveredEntries.length > 0 && (
        <div
          className="fixed z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl p-4 w-72 pointer-events-none"
          style={{ left: hovered.x, top: hovered.y }}
        >
          <p className="text-xs font-black text-white mb-3 border-b border-slate-100 dark:border-slate-700 pb-2">
            {new Date(hovered.dateKey + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
          </p>
          <div className="space-y-3">
            {hoveredEntries.map(e => (
              <div key={e.id} className="flex items-start gap-2.5">
                <div
                  className="w-8 h-8 rounded-full flex items-center justify-center text-white text-sm font-black flex-shrink-0 ring-2 ring-white dark:ring-slate-700"
                  style={{ backgroundColor: ROLE_CLR[e.role] ?? '#6B7280' }}>
                  {(e.name[0] ?? '?').toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white leading-tight">{e.name}</p>
                  <p className="text-[10px] text-slate-400 capitalize mb-1">{e.role}</p>
                  <div className="text-[10px] space-y-0.5">
                    <div className="flex items-center gap-1">
                      <span className="text-slate-400">In:</span>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">{fmtTimeLocal(e.clockIn)}</span>
                    </div>
                    {e.clockOut ? (
                      <>
                        <div className="flex items-center gap-1">
                          <span className="text-slate-400">Out:</span>
                          <span className="font-bold text-red-500">{fmtTimeLocal(e.clockOut)}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <span className="text-slate-400">Total:</span>
                          <span className="font-bold text-slate-700 dark:text-slate-300">{fmtWorked(e.clockIn, e.clockOut)}</span>
                        </div>
                      </>
                    ) : (
                      <p className="font-bold text-amber-500">Currently clocked in</p>
                    )}
                    {e.note && <p className="text-slate-400 italic truncate">"{e.note}"</p>}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// â"€â"€â"€ Main Page â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

export default function PerformancePage() {
  const router = useRouter();
  useTheme();
  const [session, setSession] = useState<Session | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [tkEntries, setTkEntries] = useState<TKEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedDate, setSelectedDate] = useState(''); // YYYY-MM-DD
  const [view, setView] = useState<'stats' | 'calendar'>('stats');
  const [basePayRate, setBasePayRate] = useState<string>('');
  const [showTierInfo, setShowTierInfo] = useState(false);
  const [channel, setChannel] = useState<Channel>('stackbargains');

  useEffect(() => {
    try {
      const saved = localStorage.getItem(CHANNEL_KEY);
      if (CHANNELS.some(c => c.id === saved)) setChannel(saved as Channel);
    } catch { /* private window: start on Stack Bargains */ }
  }, []);

  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  useEffect(() => {
    fetch('/api/me').then(r => r.ok ? r.json() : null).then(s => {
      if (!s) { router.push('/login'); return; }
      if (s.role !== 'admin' && s.role !== 'manager' && s.role !== 'host') { router.push('/login'); return; }
      setSession(s);
    });
    Promise.all([
      fetch('/api/sales', { cache: 'no-store' }).then(r => r.json()),
      fetch('/api/timekeeping').then(r => r.json()),
    ]).then(([salesData, tkData]) => {
      if (salesData?.error) setError(salesData.error);
      else setOrders(Array.isArray(salesData) ? salesData : []);
      setTkEntries(Array.isArray(tkData) ? tkData : []);
      setLoading(false);
    }).catch(e => { setError(e.message); setLoading(false); });
  }, []);

  // Everything below is one channel's shows. The sheet holds both.
  const channelOrders = useMemo(() => orders.filter(o => channelOf(o) === channel), [orders, channel]);

  // How many show dates each channel has, for the switch.
  const channelDays = useMemo(() => {
    const out = {} as Record<Channel, number>;
    for (const c of CHANNELS) out[c.id] = new Set(orders.filter(o => channelOf(o) === c.id).map(o => o.tab)).size;
    return out;
  }, [orders]);

  // All available show dates sorted newest → oldest
  const showDates = useMemo(() => {
    const tabs = Array.from(new Set(channelOrders.map(o => o.tab).filter(Boolean)));
    return tabs
      .sort((a, b) => parseTabDate(b).getTime() - parseTabDate(a).getTime())
      .map(tabToISO)
      .filter(Boolean);
  }, [channelOrders]);

  // The other channel may not have run on the date being looked at; land on
  // its newest show rather than an empty page.
  function pickChannel(c: Channel) {
    if (c === channel) return;
    setChannel(c);
    try { localStorage.setItem(CHANNEL_KEY, c); } catch { /* not remembered, still switches */ }
    const tabs = new Set(orders.filter(o => channelOf(o) === c).map(o => o.tab));
    if (!selectedDate || !tabs.has(isoToTab(selectedDate))) {
      const newest = Array.from(tabs).sort((a, b) => parseTabDate(b).getTime() - parseTabDate(a).getTime())[0];
      setSelectedDate(newest ? tabToISO(newest) : '');
    }
  }

  // Default to most recent date once data loads
  useEffect(() => {
    if (showDates.length > 0 && !selectedDate) {
      setSelectedDate(showDates[0]);
    }
  }, [showDates]);

  const openableDates = useMemo(() => new Set(showDates), [showDates]);

  // Prev / Next navigable dates
  const currentIdx = showDates.indexOf(selectedDate);
  const prevDate = currentIdx < showDates.length - 1 ? showDates[currentIdx + 1] : null; // older
  const nextDate = currentIdx > 0 ? showDates[currentIdx - 1] : null;                   // newer

  // Orders for selected date
  const dayOrders = useMemo(() => {
    if (!selectedDate) return [];
    const targetTab = isoToTab(selectedDate);
    return channelOrders.filter(o => o.tab === targetTab);
  }, [channelOrders, selectedDate]);

  const hostStats = useMemo(() => computeHostStats(dayOrders), [dayOrders]);

  /**
   * Each host's live hours across every show that date, on both channels —
   * the long-stream bonus counts the whole day. Each channel is timed on its
   * own so the gap between a Stack show and a Swipe show isn't counted as air.
   */
  const dayLiveHours = useMemo(() => {
    const out: Record<string, number> = {};
    if (!selectedDate) return out;
    const tab = isoToTab(selectedDate);
    for (const c of CHANNELS) {
      for (const hs of computeHostStats(orders.filter(o => o.tab === tab && channelOf(o) === c.id))) {
        out[hs.host] = (out[hs.host] ?? 0) + hs.durationHours;
      }
    }
    return out;
  }, [orders, selectedDate]);

  /**
   * Each host's average across their recent shows, for the "vs your average"
   * deltas.
   *
   * Scoped to the 28 days before the selected show, matching how Whatnot
   * defines the same benchmark in-app, so a host comparing our number against
   * theirs sees the same thing. Pooled (total sales ÷ total hours) rather than
   * an average of each show's rate, so one very short show can't swing it. The
   * selected date is excluded — a show compared against itself always reads 0%.
   */
  const hostBaselines = useMemo(() => {
    const currentTab = selectedDate ? isoToTab(selectedDate) : '';
    const until = selectedDate ? parseTabDate(currentTab).getTime() : 0;
    const since = until - BENCHMARK_DAYS * 86400000;

    const byTab: Record<string, Order[]> = {};
    for (const o of channelOrders) {
      if (!o.tab || o.tab === currentTab) continue;
      const t = parseTabDate(o.tab).getTime();
      if (!(t >= since && t < until)) continue;
      (byTab[o.tab] ||= []).push(o);
    }

    const acc: Record<string, { sales: number; orders: number; hours: number; paidSales: number; paidOrders: number; shows: number }> = {};
    for (const tabOrders of Object.values(byTab)) {
      for (const hs of computeHostStats(tabOrders)) {
        // A show with no measurable duration can't contribute a rate.
        if (hs.durationHours <= 0) continue;
        const a = (acc[hs.host] ||= { sales: 0, orders: 0, hours: 0, paidSales: 0, paidOrders: 0, shows: 0 });
        a.sales += hs.totalSales;
        a.orders += hs.totalOrders;
        a.hours += hs.durationHours;
        a.paidSales += hs.paidSales;
        a.paidOrders += hs.paidOrders;
        a.shows++;
      }
    }

    const out: Record<string, HostBaseline> = {};
    for (const [host, a] of Object.entries(acc)) {
      out[host] = {
        salesPerHour: a.hours > 0 ? a.sales / a.hours : null,
        ordersPerHour: a.hours > 0 ? a.orders / a.hours : null,
        aov: a.paidOrders > 0 ? a.paidSales / a.paidOrders : null,
        shows: a.shows,
      };
    }
    return out;
  }, [channelOrders, selectedDate]);

  /**
   * A host sees only the shows on the sheet host name an admin linked to their
   * account — an exact, case-insensitive match on that one name.
   *
   * This used to match the account name against the sheet by substring, which
   * leaked: two Williams both matched "William", and a host called "Ann"
   * matched "Joanna". With no link set we show nothing at all rather than
   * guess, so an unlinked account can never land on someone else's figures.
   */
  const myHostName = session?.role === 'host' ? (session.hostName ?? '').trim().toLowerCase() : null;
  const isMine = (host: string) => myHostName !== null && host.trim().toLowerCase() === myHostName;

  const visibleHostStats = useMemo(() => {
    if (session?.role !== 'host') return hostStats;
    if (!myHostName) return [];
    return hostStats.filter(hs => isMine(hs.host));
  }, [hostStats, session, myHostName]);

  const hostDayOrders = useMemo(() => {
    if (session?.role !== 'host') return dayOrders;
    if (!myHostName) return [];
    return dayOrders.filter(o => isMine(o.host ?? ''));
  }, [dayOrders, session, myHostName]);

  if (!session) return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900 flex items-center justify-center">
      <div className="text-slate-400 text-sm">Loading...</div>
    </div>
  );

  return (
    <div className="flex h-screen bg-slate-50 dark:bg-slate-900 overflow-hidden">
      <Sidebar role={session.role} userName={session.name} />
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        {/* pl-16 below md keeps the title clear of the sidebar's floating
            hamburger, which is fixed at top-4 left-4 on small screens. */}
        <header className="h-16 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3 pl-16 pr-4 md:px-6 flex-shrink-0 shadow-sm">
          {/* Three tabs plus a title don't fit a phone, and a half-clipped
              "Perfor…" is worse than none — the sidebar already says which
              page this is. Both come back as soon as there's room. */}
          <div className="hidden sm:block min-w-0">
            <h1 className="text-lg font-black text-white truncate">Performance</h1>
            <p className="text-xs text-slate-400 truncate">{today}</p>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <div className="flex bg-slate-100 dark:bg-slate-700 rounded-lg p-0.5 gap-0.5">
              <button
                onClick={() => setView('stats')}
                className={`px-3 py-1.5 rounded-md text-xs font-bold transition-all ${view === 'stats' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'}`}
              >
                <span className="hidden sm:inline">Show </span>Stats
              </button>
              <button
                onClick={() => setView('calendar')}
                className={`px-3 py-1.5 rounded-md text-xs font-bold transition-all flex items-center gap-1.5 ${view === 'calendar' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'}`}
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                {/* One flex item, or the button's gap-1.5 lands between
                    "Team" and "Calendar" as a second word space. */}
                <span><span className="hidden sm:inline">Team </span>Calendar</span>
              </button>
            </div>
            {/* Decorative — dropped first when the header runs out of room. */}
            <span className="hidden md:inline-block text-xs bg-slate-800 text-slate-300 border border-slate-700 px-2.5 py-1 rounded-full font-bold capitalize">{session.role}</span>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6">
          {loading ? (
            <div className="flex items-center justify-center h-64 text-slate-400 text-sm">Loading...</div>
          ) : error ? (
            <div className="bg-white dark:bg-slate-800 border border-red-200 dark:border-red-800 border-l-4 border-l-red-500 rounded-xl p-6">
              <p className="font-bold text-red-600 mb-1">Error loading data</p>
              <p className="text-sm text-slate-500 dark:text-slate-400 font-mono">{error}</p>
            </div>
          ) : view === 'calendar' ? (
            <TeamCalendar entries={tkEntries} orders={orders} />
          ) : (
            <>
              {/* Channel */}
              <div role="tablist" aria-label="Channel" className="flex gap-1 p-1 mb-4 w-full sm:w-fit bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm">
                {CHANNELS.map(c => {
                  const on = c.id === channel;
                  return (
                    <button key={c.id} role="tab" aria-selected={on} onClick={() => pickChannel(c.id)}
                      title={`${channelDays[c.id]} show date${channelDays[c.id] === 1 ? '' : 's'} on ${c.label}`}
                      className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-bold whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${on
                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-sm'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 hover:bg-slate-50 dark:hover:text-slate-200 dark:hover:bg-slate-700'}`}>
                      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${c.id === 'swipebargains' ? 'bg-violet-500' : 'bg-red-500'}`} />
                      {c.label}
                      <span className={`hidden sm:inline text-xs font-semibold tabular-nums ${on ? 'opacity-60' : 'text-slate-400'}`}>{channelDays[c.id]}</span>
                    </button>
                  );
                })}
              </div>

              {/* Date picker bar */}
              <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm p-3 sm:p-4 mb-6 flex items-center justify-between gap-2 sm:gap-4">
                <button
                  onClick={() => prevDate && setSelectedDate(prevDate)}
                  disabled={!prevDate}
                  aria-label="Previous show"
                  className="flex-shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-bold border border-slate-200 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                  <span className="hidden sm:inline">Prev Show</span>
                </button>

                <div className="flex flex-wrap items-center gap-3 flex-1 min-w-0 justify-center">
                  <div className="text-center">
                    <p className="text-xs text-slate-400 font-semibold uppercase tracking-wide mb-1">Show Date</p>
                    <p className="text-lg font-black text-slate-900 dark:text-white">
                      {selectedDate ? isoToDisplay(selectedDate) : '—'}
                    </p>
                  </div>
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={e => setSelectedDate(e.target.value)}
                    className="text-sm px-3 py-2 border border-slate-200 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400 bg-white"
                  />
                </div>

                <button
                  onClick={() => nextDate && setSelectedDate(nextDate)}
                  disabled={!nextDate}
                  aria-label="Next show"
                  className="flex-shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-bold border border-slate-200 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                >
                  <span className="hidden sm:inline">Next Show</span>
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                </button>
              </div>

              {/* Results */}
              {session.role === 'host' && !myHostName ? (
                <div className="bg-white dark:bg-slate-800 rounded-2xl border border-amber-300 dark:border-amber-800 p-8 text-center">
                  <div className="text-3xl mb-3">🔗</div>
                  <p className="font-black text-slate-900 dark:text-white text-sm">Your account isn&apos;t linked to a host yet</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 max-w-md mx-auto leading-relaxed">
                    Your shows are recorded in the sales sheet under a host name, and an admin needs to connect that
                    name to your account before your stats can show here. Ask an admin to open User Management and set
                    the host name for <strong className="text-slate-700 dark:text-slate-200">{session.name}</strong>.
                  </p>
                  <p className="text-[11px] text-slate-400 mt-3">
                    Nothing is shown until then, so you never see another host&apos;s numbers by mistake.
                  </p>
                </div>
              ) : channelOrders.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-48 text-center">
                  <div className="text-4xl mb-3">📺</div>
                  <p className="text-slate-500 dark:text-slate-400 font-semibold text-sm">No {channelLabel(channel)} shows yet</p>
                  <p className="text-slate-400 text-xs mt-1 max-w-sm">
                    Sales rows with <span className="font-mono">{channel}</span> in the Channel column (Q) of the sales sheet show up here.
                  </p>
                </div>
              ) : dayOrders.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-48 text-center">
                  <div className="text-4xl mb-3">📅</div>
                  <p className="text-slate-500 dark:text-slate-400 font-semibold text-sm">No show data for this date</p>
                  <p className="text-slate-400 text-xs mt-1">Try a different date or use the arrows to navigate</p>
                </div>
              ) : (
                <>
                  {/* Daily Tier Performance header */}
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h2 className="font-black text-slate-900 dark:text-white text-base">
                        {isoToDisplay(selectedDate)}
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        {channelLabel(channel)} · Daily Tier Performance · {visibleHostStats.length} livestream{visibleHostStats.length !== 1 ? 's' : ''} · {hostDayOrders.length} items ran
                      </p>
                    </div>
                    <button
                      onClick={() => setShowTierInfo(v => !v)}
                      className="text-xs font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/30 px-3 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-700 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors"
                    >
                      How Tiers Work
                    </button>
                  </div>

                  {/* How Tiers Work — glass modal */}
                  {showTierInfo && (
                    <div
                      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
                      style={{ backgroundColor: 'rgba(0,0,0,0.55)' }}
                      onClick={() => setShowTierInfo(false)}
                    >
                      <div
                        /* 7 tiers plus the margin rule is taller than a short
                           laptop screen, so the panel scrolls rather than
                           running off the top and bottom. */
                        className="relative w-full max-w-sm rounded-2xl p-6 shadow-2xl max-h-[85vh] overflow-y-auto"
                        style={{
                          background: 'rgba(255,255,255,0.18)',
                          backdropFilter: 'blur(24px)',
                          WebkitBackdropFilter: 'blur(24px)',
                          border: '1px solid rgba(255,255,255,0.3)',
                        }}
                        onClick={e => e.stopPropagation()}
                      >
                        <div className="flex items-center justify-between mb-4">
                          <p className="text-base font-black text-white">How Tiers Work</p>
                          <button
                            onClick={() => setShowTierInfo(false)}
                            className="w-7 h-7 rounded-full flex items-center justify-center text-white/60 hover:text-white hover:bg-white/20 transition-colors"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                        <p className="text-white/60 text-xs mb-4 leading-relaxed">Tier is based on <strong className="text-white/80">profit per hour</strong> earned during the stream. The host earns the matching hourly rate for the full show duration.</p>
                        <div className="space-y-2">
                          {PAY_TIERS.map(t => (
                            <div
                              key={t.num}
                              className="rounded-xl px-4 py-2.5 flex items-center justify-between gap-3"
                              style={{ background: `linear-gradient(135deg, ${t.gradFrom} 0%, ${t.gradTo} 100%)` }}
                            >
                              <div className="min-w-0">
                                <p className="text-white font-black text-sm leading-tight">Tier {t.num}</p>
                                <p className="text-white/60 text-[11px] mt-0.5">{t.range}</p>
                              </div>
                              <div className="text-right flex-shrink-0">
                                <span className="text-white font-black text-base">{t.payLabel}</span>
                                <p className="text-white/50 text-[10px]">${t.pay * 4} for a 4-hour show</p>
                              </div>
                            </div>
                          ))}
                        </div>
                        <div className="mt-4 rounded-xl bg-white/10 px-4 py-3">
                          <p className="text-white font-black text-xs mb-1">The {MARGIN_GATE_PCT}% margin rule</p>
                          <p className="text-white/60 text-[11px] leading-relaxed">
                            Tiers from ${MARGIN_GATE_FROM_PROFIT}/hr profit up also need a {MARGIN_GATE_PCT}%+ overall margin.
                            Hit the profit but miss the margin and the show pays one tier lower.
                            Non-streaming hours are paid at the base rate, set on the Pay Calculator.
                          </p>
                        </div>
                        <div className="mt-2 rounded-xl bg-white/10 px-4 py-3">
                          <p className="text-white font-black text-xs mb-1">Long-stream bonus</p>
                          <p className="text-white/60 text-[11px] leading-relaxed">
                            Stream pay × {LONG_STREAM_RULE} live in a day. Breaks and separate shows that day count toward it.
                          </p>
                        </div>
                        <p className="text-white/40 text-[10px] text-center mt-4">Tap anywhere outside to close</p>
                      </div>
                    </div>
                  )}

                  {/* Host cards — sorted by Net Revenue (rank 1 = highest) */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-5">
                    {[...visibleHostStats].sort((a, b) => b.totalSales - a.totalSales).map((hs, idx) => {
                      const rank          = idx + 1;
                      const rankStyle     = getRankStyle(rank);
                      const color         = HOST_COLORS[hs.colorIdx % HOST_COLORS.length];
                      const profitPerHour = hs.durationHours > 0 ? hs.totalProfit / hs.durationHours : null;
                      const revenuePerHour = hs.durationHours > 0 ? hs.totalSales  / hs.durationHours : null;
                      const itemsRanPerHour = hs.durationHours > 0 ? hs.itemsRan / hs.durationHours : null;
                      const tierInfo      = resolvePayTier(profitPerHour, hs.overallMargin);
                      const tier          = tierInfo.tier;
                      const dayHours      = dayLiveHours[hs.host] ?? hs.durationHours;
                      const longX         = longStreamMultiplier(dayHours);
                      const estimatedPay  = tier && hs.durationHours > 0 ? tier.pay * hs.durationHours * longX : null;
                      const parsedBase    = parseFloat(basePayRate);
                      const basePay       = !tier && hs.durationHours > 0 && !isNaN(parsedBase) && parsedBase > 0 ? parsedBase * hs.durationHours : null;
                      const timeRange     = fmtTimeRange(hs.startTs, hs.endTs);

                      const stats = [
                        { label: 'Total Sales',      value: `$${fmtMoney(hs.totalSales)}`,  valueClass: 'text-slate-900 dark:text-white font-black' },
                        { label: 'Items Ran',        value: String(hs.itemsRan), valueClass: 'text-slate-700 dark:text-slate-300 font-bold' },
                        { label: 'Orders / Units',   value: hs.totalOrders === hs.totalUnits ? `${hs.totalOrders}` : `${hs.totalOrders} / ${hs.totalUnits}`, valueClass: 'text-slate-700 dark:text-slate-300 font-bold' },
                        { label: 'Failed / Cancelled', value: String(hs.voidedCount), valueClass: hs.voidedCount > 0 ? 'text-red-500 font-black' : 'text-slate-700 dark:text-slate-300 font-bold' },
                        { label: 'Show Duration',    value: hs.durationHours > 0 ? fmtDuration(hs.durationHours) : hs.totalOrders < 2 ? 'N/A (1 order)' : '—', valueClass: 'text-slate-700 dark:text-slate-300 font-bold' },
                        { label: 'Gross Profit',     value: `$${fmtMoney(hs.totalProfit)}`,  valueClass: `font-black ${hs.totalProfit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}` },
                        { label: 'Overall Margin',   value: `${hs.overallMargin.toFixed(1)}%`, valueClass: `font-black ${hs.overallMargin >= 15 ? 'text-emerald-600 dark:text-emerald-400' : hs.overallMargin >= 0 ? 'text-amber-500' : 'text-red-500'}` },
                        { label: 'Profit per Hour',  value: profitPerHour !== null ? `$${fmtMoney(profitPerHour)}/hr` : '—', valueClass: `font-black ${profitPerHour !== null && profitPerHour >= 300 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-500'}` },
                        { label: 'Revenue per Hour', value: revenuePerHour !== null ? `$${fmtMoney(revenuePerHour)}` : '—', valueClass: 'text-slate-500 dark:text-slate-400 font-bold' },
                        { label: 'Items Ran per Hour', value: itemsRanPerHour !== null ? String(Math.round(itemsRanPerHour)) : '—', valueClass: 'text-slate-700 dark:text-slate-300 font-bold' },
                        // Orders per Hour used to sit here — it's the same number
                        // as the Est. Orders/hr tile above.
                      ];

                      return (
                        <div key={`${hs.host}|${hs.livestream}`} className="flex flex-col rounded-xl shadow-sm">
                          {/* Gradient tier header */}
                          <div
                            className="px-5 py-4 flex items-center gap-3 relative group rounded-t-xl"
                            style={{ background: `linear-gradient(135deg, ${rankStyle.gradFrom} 0%, ${rankStyle.gradTo} 100%)` }}
                          >
                            {/* Tier tooltip on hover */}
                            <div className="absolute left-4 bottom-full z-30 pointer-events-none invisible group-hover:visible opacity-0 group-hover:opacity-100 transition-all duration-150 pb-2">
                              <div className="bg-slate-900 text-white rounded-xl shadow-xl px-3.5 py-2.5 whitespace-nowrap">
                                <p className="text-[10px] font-black uppercase tracking-widest text-white/50 mb-1">Pay Tier</p>
                                <p className="text-sm font-black leading-tight">
                                  {tier ? `Tier ${tier.num} — ${tier.range}` : 'No Tier Reached'}
                                </p>
                                <p className="text-xs text-white/60 mt-0.5">
                                  {tier ? `$${tier.pay}/hr streaming rate` : 'Base pay applies'}
                                </p>
                                {tierInfo.tieredDown && tierInfo.earned && (
                                  <p className="text-xs text-amber-300 mt-1">
                                    Dropped from Tier {tierInfo.earned.num} ({tierInfo.earned.payLabel}) — margin under {MARGIN_GATE_PCT}%
                                  </p>
                                )}
                              </div>
                              <div className="w-2.5 h-2.5 bg-slate-900 rotate-45 -mt-1.5 ml-4" />
                            </div>
                            <div className="flex-shrink-0 w-8 h-8 flex items-center justify-center">
                              <TierCrownIcon tierNum={tier?.num} />
                            </div>
                            <div
                              className="w-11 h-11 rounded-full flex items-center justify-center text-white font-black text-lg flex-shrink-0 shadow-md"
                              style={{ backgroundColor: color }}
                            >
                              {hs.host[0]?.toUpperCase()}
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-black text-white text-base leading-tight truncate">{hs.host}</p>
                              {timeRange && <p className="text-white/65 text-xs leading-tight mt-0.5">{timeRange}</p>}
                            </div>
                            <div className="flex-shrink-0 bg-black/25 rounded-full px-3.5 py-1.5">
                              <span className="text-white font-black text-sm">${fmtMoney(hs.totalSales)}</span>
                            </div>
                            <svg className="w-5 h-5 text-white/50 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
                            </svg>
                          </div>

                          {/* Stats box */}
                          <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 border-t-0 rounded-b-xl overflow-hidden">
                            {/* Headline pace tiles */}
                            <ShowPaceGrid hs={hs} baseline={hostBaselines[hs.host]} />

                            {/* Swipeable trends for those same metrics */}
                            <ShowTrendStrip hs={hs} dayOrders={hostDayOrders} />

                            {/* Stats list */}
                            <div className="px-5 py-4 space-y-3">
                              {stats.map(s => (
                                <div key={s.label} className="flex items-center justify-between gap-2">
                                  <span className="text-sm text-slate-500 dark:text-slate-400">{s.label}</span>
                                  <span className={`text-sm ${s.valueClass}`}>{s.value}</span>
                                </div>
                              ))}
                              {hs.voidedCount > 0 && (
                                <p className="text-[10px] text-slate-400 leading-snug pt-1">
                                  Failed and cancelled items count toward Items Ran but are left out of sales, profit and margin.
                                </p>
                              )}
                            </div>

                            {/* Pay rate footer */}
                            {hs.durationHours > 0 && (
                              <div className={`px-5 py-3 border-t border-slate-100 dark:border-slate-700 ${tier ? `${tier.bg} ${tier.border}` : 'bg-slate-50 dark:bg-slate-700/30'}`}>
                                {tier ? (
                                  <div className="flex items-center justify-between">
                                    <div>
                                      <p className={`text-xs font-black ${tier.text}`}>Estimated Pay This Show · Tier {tier.num}</p>
                                      <p className="text-[10px] text-slate-400 mt-0.5">
                                        ${tier.pay}/hr × {fmtDuration(hs.durationHours)}{longX > 1 && <> × {longX}</>} = <strong>${fmtMoney(estimatedPay!)}</strong>
                                      </p>
                                      {longX > 1 && (
                                        <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold mt-0.5">
                                          {longX}x long-stream bonus — live {fmtDuration(dayHours)} this day
                                        </p>
                                      )}
                                      {tierInfo.tieredDown && tierInfo.earned && (
                                        <p className="text-[10px] text-amber-600 dark:text-amber-400 font-bold mt-0.5">
                                          Tiered down from {tierInfo.earned.payLabel} — margin {hs.overallMargin.toFixed(1)}% is under {MARGIN_GATE_PCT}%
                                        </p>
                                      )}
                                    </div>
                                    <span className={`text-xl font-black ${tier.text}`}>${fmtMoney(estimatedPay!)}</span>
                                  </div>
                                ) : basePay !== null ? (
                                  <div className="flex items-center justify-between">
                                    <div>
                                      <p className="text-xs font-black text-slate-500 dark:text-slate-400">Base Pay (no tier reached)</p>
                                      <p className="text-[10px] text-slate-400 mt-0.5">
                                        ${parsedBase}/hr × {fmtDuration(hs.durationHours)} = <strong>${fmtMoney(basePay!)}</strong>
                                        {profitPerHour !== null && <span className="ml-1 opacity-70">· ${fmtMoney(profitPerHour)}/hr profit</span>}
                                      </p>
                                    </div>
                                    <span className="text-xl font-black text-slate-500 dark:text-slate-300">${fmtMoney(basePay)}</span>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-2">
                                    <span className="text-[10px] text-slate-400">Duration needed to calculate pay</span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <ViewersSection
                    date={selectedDate}
                    channel={channel}
                    isHost={session?.role === 'host'}
                    openable={openableDates}
                    onPick={setSelectedDate}
                  />

                  {/* Margin Analyzer — admin / manager / host only.
                      Failed/cancelled rows have no profit recorded, so they'd
                      otherwise be flagged here as underpriced items. */}
                  {(session?.role === 'admin' || session?.role === 'manager' || session?.role === 'host') && (
                    <MarginAnalyzer orders={hostDayOrders.filter(o => !isVoided(o))} date={selectedDate} brand={channelLabel(channel)} />
                  )}

                  <TierHistorySection
                    allOrders={channelOrders}
                    myName={session?.role === 'host' ? (session.hostName ?? '') : null}
                  />
                </>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
