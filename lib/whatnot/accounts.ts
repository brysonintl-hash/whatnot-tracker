// ─── The Whatnot seller accounts ───────────────────────────────────────────
//
// Stack Bargains is the main account: everything that reads Whatnot uses it.
// Swipe Bargains is a second channel used only on the shipping desk, to make
// its labels here with a name on them. Each has its own token and its own
// folder of data, so the two never mix.

import type { Channel } from '../sampleData';
import { hasToken, makeClient, whatnot, type WhatnotClient } from './client';
import { mainShipStore, shipStoreAt, type ShipStore } from './store';

export type WhatnotAccount = {
  channel: Channel;
  label: string;
  /** The Railway variable holding this account's API token. */
  tokenEnv: string;
  /** Its folder under DATA_DIR. */
  folder: string;
};

export const ACCOUNTS: WhatnotAccount[] = [
  { channel: 'stackbargains', label: 'Stack Bargains', tokenEnv: 'WHATNOT_API_KEY', folder: 'whatnot' },
  { channel: 'swipebargains', label: 'Swipe Bargains', tokenEnv: 'WHATNOT_API_KEY_SWIPE', folder: 'whatnot-swipe' },
];

export const MAIN_CHANNEL: Channel = 'stackbargains';

export const accountFor = (c: Channel): WhatnotAccount => ACCOUNTS.find(a => a.channel === c) ?? ACCOUNTS[0];

/** Anything that isn't a known second channel is the main one. */
export function parseChannel(v: unknown): Channel {
  return ACCOUNTS.some(a => a.channel === v) ? (v as Channel) : MAIN_CHANNEL;
}

export const isConnected = (c: Channel): boolean => hasToken(accountFor(c).tokenEnv);

const clients = new Map<Channel, WhatnotClient>([[MAIN_CHANNEL, whatnot]]);
const stores = new Map<Channel, ShipStore>([[MAIN_CHANNEL, mainShipStore]]);

export function whatnotFor(c: Channel): WhatnotClient {
  let client = clients.get(c);
  if (!client) clients.set(c, (client = makeClient(accountFor(c).tokenEnv)));
  return client;
}

export function shipStoreFor(c: Channel): ShipStore {
  let store = stores.get(c);
  if (!store) stores.set(c, (store = shipStoreAt(accountFor(c).folder)));
  return store;
}

/** What the shipping page offers: every account, and whether it has a token yet. */
export const channelList = () =>
  ACCOUNTS.map(a => ({ id: a.channel, label: a.label, connected: hasToken(a.tokenEnv) }));
