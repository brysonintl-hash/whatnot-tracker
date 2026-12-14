import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { findByUsername } from '@/lib/userStore';
import { getSalesData } from '@/lib/sheets';
import { channelOf } from '@/lib/sampleData';
import { parseTimestamp } from '@/lib/hostDay';
import { hasToken } from '@/lib/whatnot/client';
import { getAnalytics, getHostAssignments } from '@/lib/whatnot/store';
import { MAIN_CHANNEL } from '@/lib/whatnot/accounts';
import { viewerShows, type SheetMark } from '@/lib/whatnot/viewers';
import { topUpViewerNumbers } from '@/lib/whatnot/viewerSync';

export const dynamic = 'force-dynamic';

// "M/D/YY" → "YYYY-MM-DD"
function tabDate(tab: string): string | null {
  const m = tab.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return null;
  const y = Number(m[3]) < 100 ? Number(m[3]) + 2000 : Number(m[3]);
  return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

/**
 * Viewer numbers for every Stack Bargains show Whatnot has finished totting
 * up. Only that account's analytics are pulled, so the sheet's other channel
 * is left out of the host match too.
 *
 * Answers with what's saved straight away and tops it up from Whatnot in the
 * background; `refreshing` tells the page to ask again shortly.
 */
export async function GET() {
  const session = await getSession();
  if (!session || !['admin', 'manager', 'host'].includes(session.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const connected = hasToken();
  const refreshing = connected && topUpViewerNumbers();

  const assigned: Record<string, string> = {};
  for (const a of Object.values(getHostAssignments())) assigned[a.showId] = a.host;

  // Without the sheet, hosts fall back to what was set on the Hosts page.
  let marks: SheetMark[] = [];
  let note: string | undefined;
  try {
    marks = (await getSalesData())
      .filter(o => o.host && channelOf(o) === MAIN_CHANNEL)
      .flatMap(o => {
        const date = tabDate(o.tab);
        return date ? [{ at: parseTimestamp(o.timestamp), date, host: o.host }] : [];
      });
  } catch (e) {
    console.error('whatnot/viewers: sales read failed', e);
    note = 'The sales sheet could not be read, so some shows may be missing a host.';
  }

  let shows = viewerShows(Object.values(getAnalytics()), marks, assigned);

  // A host sees only their own shows, the same rule as the rest of Performance.
  if (session.role === 'host') {
    const mine = ((await findByUsername(session.username))?.hostName ?? '').trim().toLowerCase();
    shows = mine ? shows.filter(s => s.host?.trim().toLowerCase() === mine) : [];
  }

  return NextResponse.json({ connected, refreshing, shows, note });
}
