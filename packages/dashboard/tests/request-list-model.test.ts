import { describe, expect, it } from 'vitest';
import { rowName } from '../ui/event-names.js';
import { buildList, mergeRequests, olderThanPage, outcome } from '../ui/request-list-model.js';

interface Item {
  id: string;
  timestamp: number;
  method: string;
  path: string;
  provider: string | null;
  eventType: string | null;
  responseStatus: number | null;
  durationMs: number | null;
  replayedFromId: string | null;
  hasError: boolean;
  flagged: boolean;
}

let clock = 1_000;
function item(id: string, changes: Partial<Item> = {}): Item {
  clock += 1_000;
  return {
    id,
    timestamp: clock,
    method: 'POST',
    path: '/hooks',
    provider: null,
    eventType: null,
    responseStatus: 200,
    durationMs: 5,
    replayedFromId: null,
    hasError: false,
    flagged: false,
    ...changes,
  };
}

const newestFirst = (...items: Item[]) => [...items].sort((a, b) => b.timestamp - a.timestamp);
const none = { tab: 'all', total: undefined } as const;

describe('request list model', () => {
  it('nests a replay chain under the root and groups by the newest attempt', () => {
    const a = item('a-original-id', { responseStatus: 500 });
    const b = item('b-replay-id', { responseStatus: 500, replayedFromId: a.id });
    const c = item('c-replay-id', { responseStatus: 200, replayedFromId: b.id });
    const list = buildList(newestFirst(a, b, c), { ...none, total: 3 });
    expect(list.attention).toEqual([]);
    expect(list.working).toHaveLength(1);
    const [entry] = list.working;
    expect(entry?.item.id).toBe(a.id);
    expect(entry?.latest.id).toBe(c.id);
    expect(entry?.replays.map(({ id }) => id)).toEqual([b.id, c.id]);
    expect(entry?.note).toBe('Replayed 2× · now working');
    expect(entry?.mark).toBe('ring');
    expect(list.counts.all).toBe('1');
  });

  it('keeps a still-failing original in attention with a note', () => {
    const a = item('a-original-id', { responseStatus: 500 });
    const b = item('b-replay-id', { responseStatus: 503, replayedFromId: a.id });
    const list = buildList(newestFirst(a, b), none);
    expect(list.attention).toHaveLength(1);
    expect(list.attention[0]?.note).toBe('Replayed once · still failing');
    expect(list.attention[0]?.mark).toBe('dot');
    expect(list.counts).toEqual({ all: '1', attention: '1', working: '0' });
  });

  it('shows an orphan replay with replayOf', () => {
    const orphan = item('orphan-replay', { responseStatus: 500, replayedFromId: 'abcdef123456' });
    const [entry] = buildList([orphan], none).attention;
    expect(entry?.replayOf).toBe('abcdef12');
    expect(entry?.note).toBeNull();
  });

  it('classifies 4xx as square, 5xx and no response as dot, 2xx and 3xx as ring', () => {
    const items = [
      item('ok', { responseStatus: 204 }),
      item('moved', { responseStatus: 302 }),
      item('rejected', { responseStatus: 422 }),
      item('crashed', { responseStatus: 500 }),
      item('down', { responseStatus: null, hasError: true }),
    ];
    expect(items.map(outcome)).toEqual(['worked', 'worked', 'rejected', 'crashed', 'no-response']);
    const list = buildList(newestFirst(...items), none);
    const marks = Object.fromEntries(
      [...list.attention, ...list.working].map((entry) => [entry.item.id, entry.mark]),
    );
    expect(marks).toEqual({
      ok: 'ring',
      moved: 'ring',
      rejected: 'square',
      crashed: 'dot',
      down: 'dot',
    });
  });

  it('adds + to counts while older captures are not loaded', () => {
    const items = newestFirst(
      item('x', { responseStatus: 500 }),
      item('y'),
      item('z', { responseStatus: 404 }),
    );
    expect(buildList(items, { ...none, total: 10 }).counts).toEqual({
      all: '3+',
      attention: '2+',
      working: '1+',
    });
    expect(buildList(items, { ...none, total: 3 }).counts.all).toBe('3');
  });

  it('merges live captures into loaded pages without duplicates', () => {
    const a = item('a');
    const b = item('b');
    const c = item('c');
    const b2 = { ...b, responseStatus: 500 };
    expect(mergeRequests([b, a], [c, b2]).map(({ id }) => id)).toEqual(['c', 'b', 'a']);
    expect(mergeRequests([b, a], [c, b2])[1]?.responseStatus).toBe(500);
    const older = item('older');
    older.timestamp = 1;
    expect(mergeRequests([c, b], [older]).map(({ id }) => id)).toEqual(['c', 'b', 'older']);
  });

  it('filters by provider, status family and replays only, and the attention and working tabs', () => {
    const stripe = item('stripe-1', { provider: 'stripe', responseStatus: 500 });
    const github = item('github-1', { provider: 'github', responseStatus: 200 });
    const plain = item('plain-1', { responseStatus: 404 });
    const replay = item('replay-1', {
      provider: 'stripe',
      responseStatus: 200,
      replayedFromId: stripe.id,
    });
    const items = newestFirst(stripe, github, plain, replay);
    const ids = (list: ReturnType<typeof buildList>) =>
      [...list.attention, ...list.working].map((entry) => entry.item.id).sort();
    expect(ids(buildList(items, { ...none, provider: 'github' }))).toEqual(['github-1']);
    expect(ids(buildList(items, { ...none, statusFamily: '4xx' }))).toEqual(['plain-1']);
    expect(ids(buildList(items, { ...none, statusFamily: 'none' }))).toEqual([]);
    expect(ids(buildList(items, { ...none, replaysOnly: true }))).toEqual(['stripe-1']);
    const attentionTab = buildList(items, { ...none, tab: 'attention' });
    expect(attentionTab.working).toEqual([]);
    expect(attentionTab.attention.map((entry) => entry.item.id)).toEqual(['plain-1']);
    const workingTab = buildList(items, { ...none, tab: 'working' });
    expect(workingTab.attention).toEqual([]);
    expect(workingTab.counts).toEqual({ all: '3', attention: '1', working: '2' });
  });

  it('names rows by provider and event, falling back to the raw event type, then METHOD /path', () => {
    expect(rowName(item('1', { provider: 'stripe', eventType: 'invoice.payment_failed' }))).toEqual(
      { text: 'Stripe · payment failed', mono: false },
    );
    expect(rowName(item('2', { provider: 'github', eventType: 'pull_request.opened' })).text).toBe(
      'GitHub · pull request opened',
    );
    expect(rowName(item('3', { provider: 'stripe', eventType: 'charge.weird_new_event' }))).toEqual(
      {
        text: 'Stripe · charge.weird_new_event',
        mono: false,
      },
    );
    expect(rowName(item('4', { method: 'GET', path: '/orders' }))).toEqual({
      text: 'GET /orders',
      mono: true,
    });
    expect(
      rowName(
        item('5', { provider: 'unknown-provider', eventType: null, method: 'POST', path: '/x' }),
      ).text,
    ).toBe('unknown-provider · POST /x');
    expect(rowName(item('6', { provider: 'shopify', eventType: 'orders/create' })).text).toBe(
      'Shopify · order created',
    );
    expect(rowName(item('7', { provider: 'clerk', eventType: 'user.created' })).text).toBe(
      'Clerk · user created',
    );
  });
});

describe('olderThanPage', () => {
  it('keeps older rows that share the oldest timestamp of a full page', () => {
    const newest = item('a', { timestamp: 5_000 });
    const edge = item('b', { timestamp: 3_000 });
    const sameInstant = item('c', { timestamp: 3_000 });
    const older = item('d', { timestamp: 1_000 });
    const page = [newest, edge];
    const kept = olderThanPage([newest, edge, sameInstant, older], page);
    expect(mergeRequests(kept, page).map(({ id }) => id)).toEqual(['a', 'b', 'c', 'd']);
  });
});
