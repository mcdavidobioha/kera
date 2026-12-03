import { rowName } from './event-names.js';

/** @typedef {import('@kera-internal/core').RequestListItem} RequestListItem */
/** @typedef {'crashed' | 'rejected' | 'no-response' | 'worked'} Outcome */
/** @typedef {'all' | 'attention' | 'working'} ListTab */
/** @typedef {'all' | '2xx' | '3xx' | '4xx' | '5xx' | 'none'} StatusFamily */
/**
 * @typedef {object} ListEntry
 * @property {RequestListItem} item The root capture of the chain.
 * @property {{ text: string, mono: boolean }} name
 * @property {'dot' | 'square' | 'ring'} mark
 * @property {RequestListItem[]} replays Oldest first.
 * @property {RequestListItem} latest
 * @property {string | null} note
 * @property {string | null} replayOf
 */

/**
 * @param {Pick<RequestListItem, 'responseStatus'>} request
 * @returns {Outcome}
 */
export function outcome({ responseStatus }) {
  if (responseStatus === null) return 'no-response';
  if (responseStatus >= 500) return 'crashed';
  if (responseStatus >= 400) return 'rejected';
  return 'worked';
}

const marks = { crashed: 'dot', 'no-response': 'dot', rejected: 'square', worked: 'ring' };

/**
 * Rows tied with the oldest timestamp of a full page may belong to the next page, so they stay.
 * @param {RequestListItem[]} loaded
 * @param {RequestListItem[]} page
 * @returns {RequestListItem[]}
 */
export function olderThanPage(loaded, page) {
  const oldest = page.at(-1).timestamp;
  return loaded.filter(({ timestamp }) => timestamp <= oldest);
}

// Live captures come first so a tie in timestamp keeps the newest capture on top.
/**
 * @param {RequestListItem[]} loaded
 * @param {RequestListItem[]} incoming
 * @returns {RequestListItem[]}
 */
export function mergeRequests(loaded, incoming) {
  const incomingIds = new Set(incoming.map(({ id }) => id));
  const merged = [...incoming, ...loaded.filter(({ id }) => !incomingIds.has(id))];
  const seen = new Set();
  return merged
    .filter(({ id }) => (seen.has(id) ? false : (seen.add(id), true)))
    .sort((a, b) => b.timestamp - a.timestamp);
}

function chains(items) {
  const byId = new Map(items.map((entry) => [entry.id, entry]));
  const rootOf = (entry) => {
    const visited = new Set([entry.id]);
    let current = entry;
    while (current.replayedFromId !== null) {
      const parent = byId.get(current.replayedFromId);
      if (!parent || visited.has(parent.id)) break;
      visited.add(parent.id);
      current = parent;
    }
    return current;
  };
  const groups = new Map();
  for (const entry of items) {
    const root = rootOf(entry);
    if (!groups.has(root.id)) groups.set(root.id, { root, replays: [] });
    if (entry !== root) groups.get(root.id).replays.push(entry);
  }
  return [...groups.values()].map(({ root, replays }) => {
    replays.sort((a, b) => a.timestamp - b.timestamp);
    return { root, replays, latest: replays.at(-1) ?? root };
  });
}

function replayNote(replays, latest) {
  if (replays.length === 0) return null;
  const count = replays.length === 1 ? 'once' : `${replays.length}×`;
  return `Replayed ${count} · ${outcome(latest) === 'worked' ? 'now working' : 'still failing'}`;
}

const familyOf = (status) => (status === null ? 'none' : `${Math.floor(status / 100)}xx`);

function matches({ root, replays }, { provider, statusFamily, replaysOnly }) {
  if (provider && root.provider !== provider) return false;
  if (replaysOnly && replays.length === 0 && root.replayedFromId === null) return false;
  if (statusFamily && statusFamily !== 'all') {
    return [root, ...replays].some(
      ({ responseStatus }) => familyOf(responseStatus) === statusFamily,
    );
  }
  return true;
}

/**
 * @param {RequestListItem[]} items
 * @param {{
 *   tab?: ListTab,
 *   provider?: string | undefined,
 *   statusFamily?: StatusFamily | undefined,
 *   replaysOnly?: boolean | undefined,
 *   total?: number | undefined,
 * }} view
 * @returns {{
 *   attention: ListEntry[],
 *   working: ListEntry[],
 *   counts: { all: string, attention: string, working: string },
 * }}
 */
export function buildList(items, { tab = 'all', provider, statusFamily, replaysOnly, total }) {
  const entries = chains(items)
    .filter((chain) => matches(chain, { provider, statusFamily, replaysOnly }))
    .map(({ root, replays, latest }) => ({
      item: root,
      name: rowName(root),
      mark: marks[outcome(latest)],
      replays,
      latest,
      note: replayNote(replays, latest),
      replayOf: root.replayedFromId === null ? null : root.replayedFromId.slice(0, 8),
    }));
  const attention = entries.filter(({ latest }) => outcome(latest) !== 'worked');
  const working = entries.filter(({ latest }) => outcome(latest) === 'worked');
  const more = total !== undefined && total > items.length ? '+' : '';
  return {
    attention: tab === 'working' ? [] : attention,
    working: tab === 'attention' ? [] : working,
    counts: {
      all: `${entries.length}${more}`,
      attention: `${attention.length}${more}`,
      working: `${working.length}${more}`,
    },
  };
}
