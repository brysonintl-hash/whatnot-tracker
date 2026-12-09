import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { ACCOUNTS, MAIN_CHANNEL, channelList, isConnected, parseChannel, shipStoreFor } from '@/lib/whatnot/accounts';
import { queueFor } from '@/lib/whatnot/shipQueue';
import { buildRows, defaultScope, homeScope, inScope, packingOrder, scopesOf } from '@/lib/shipmentRows';
import { canLabel } from '@/lib/shipmentAccess';

export const dynamic = 'force-dynamic';

/**
 * Whatnot shipments from one show (`?scope=show:<id>`), the marketplace
 * (`marketplace`) or everything (`all`) — the newest show by default — with
 * who made each label here and anything reported against it, plus the list
 * of shows to pick from. `?shipment=` opens on that parcel's show, for links
 * that point at one parcel. `?channel=swipebargains` reads the second seller
 * account instead of Stack Bargains.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!canLabel(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  let channel = parseChannel(req.nextUrl.searchParams.get('channel'));
  // A channel whose key has been taken away falls back to the main one.
  if (channel !== MAIN_CHANNEL && !isConnected(channel)) channel = MAIN_CHANNEL;
  // A link to one parcel opens the channel it belongs to, whichever was last open.
  const wanted = req.nextUrl.searchParams.get('shipment');
  if (wanted && !shipStoreFor(channel).getShipments().some(s => s.id === wanted)) {
    const home = ACCOUNTS.find(a => isConnected(a.channel) && shipStoreFor(a.channel).getShipments().some(s => s.id === wanted));
    if (home) channel = home.channel;
  }
  const queue = queueFor(channel);
  const connected = isConnected(channel);

  // Re-list in the background; this request answers from what's stored.
  if (connected) queue.refreshQueue({ force: req.nextUrl.searchParams.get('refresh') === '1' }).catch(() => {});

  const all = buildRows(channel);
  const scopes = scopesOf(all, new Map(shipStoreFor(channel).getShows().map(s => [s.id, s])));

  const asked = req.nextUrl.searchParams.get('scope');
  let scope = asked && scopes.some(x => x.id === asked) ? asked : defaultScope(scopes);
  const target = wanted ? all.find(r => r.shipmentId === wanted) : undefined;
  if (target && !inScope(target, scope)) scope = homeScope(target);

  const rows = all.filter(r => inScope(r, scope)).sort(packingOrder);
  // Parcels whose show isn't known yet appear only under "All" until it is.
  const unmatched = all.filter(r => !r.home).length;

  return NextResponse.json({
    rows, scopes, scope, unmatched, sync: queue.queueSync(), whatnot: connected,
    channel, channels: channelList(),
  });
}
