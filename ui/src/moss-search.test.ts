import { describe, expect, it } from 'vitest';
import {
  deliberationItem,
  lastModifiedOf,
  proposalItem,
  searchItems,
  type SearchItem,
} from './moss-search';

const dna = new Uint8Array(39).fill(1);
const hash = (n: number) => new Uint8Array(39).fill(n);
const ICON = 'data:icon';
const opts = { limit: 10, maxMatchesPerHit: 5 };
const S = 1_000_000; // one second in µs

function delib(n: number, title: string, description = '', timestamp?: number): SearchItem {
  return deliberationItem(hash(n), title, description, timestamp, [], []);
}

describe('searchItems', () => {
  it('returns nothing for an empty query', () => {
    expect(searchItems([delib(2, 'Budget')], '   ', opts, dna, ICON)).toEqual([]);
  });

  it('gives a name-only match without matches', () => {
    const [hit] = searchItems([delib(2, 'Budget 2027', 'other text', 5 * S)], 'budget', opts, dna, ICON);
    expect(hit.assetInfo).toEqual({ name: 'Deliberation: Budget 2027', icon_src: ICON });
    expect(hit.wal.hrl[0]).toBe(dna);
    expect(hit.wal.hrl[1]).toEqual(hash(2));
    expect(hit.matches).toBeUndefined();
    expect(hit.matchCount).toBeUndefined();
    expect(hit.lastModified).toBe(5000);
  });

  it('does not match the "Deliberation:" prefix of the name', () => {
    expect(searchItems([delib(2, 'Budget')], 'deliberation', opts, dna, ICON)).toEqual([]);
  });

  it('finds matches in the description, criteria, outcomes and comments, case-insensitively', () => {
    const item = deliberationItem(
      hash(2),
      'Venue',
      'Pick a park',
      1 * S,
      [{ title: 'Near a PARK', timestamp: 2 * S, comments: [{ comment: 'the park is far', timestamp: 4 * S }] }],
      [{ title: 'Book park', description: 'call the park office', timestamp: 3 * S }],
    );
    const [hit] = searchItems([item], 'park', opts, dna, ICON);
    expect(hit.matches!.map((m) => m.label)).toEqual([
      'Description',
      'Criterion',
      'Outcome',
      'Outcome: Book park',
      'Comment',
    ]);
    expect(hit.matches![1].snippet).toEqual({ before: 'Near a ', match: 'PARK', after: '' });
    expect(hit.matches![4].timestamp).toBe(4000);
    expect(hit.matchCount).toBeUndefined();
    expect(hit.lastModified).toBe(4000);
  });

  it('keeps maxMatchesPerHit matches and sets matchCount', () => {
    const item = delib(2, 'X', 'a b a b a b a');
    const [hit] = searchItems([item], 'a', { limit: 10, maxMatchesPerHit: 2 }, dna, ICON);
    expect(hit.matches).toHaveLength(2);
    expect(hit.matchCount).toBe(4);
  });

  it('gives no matches with maxMatchesPerHit 0 but still counts them', () => {
    const [hit] = searchItems([delib(2, 'X', 'aa')], 'a', { limit: 10, maxMatchesPerHit: 0 }, dna, ICON);
    expect(hit.matches).toBeUndefined();
    expect(hit.matchCount).toBe(2);
  });

  it('sorts by lastModified, most recent first, items without a time last', () => {
    const items = [
      delib(2, 'tea old', '', 1 * S),
      delib(3, 'tea none'),
      delib(4, 'tea new', '', 9 * S),
      proposalItem(hash(5), 'tea proposal', '', 5 * S),
    ];
    const names = searchItems(items, 'tea', opts, dna, ICON).map((h) => h.assetInfo.name);
    expect(names).toEqual([
      'Deliberation: tea new',
      'Proposal: tea proposal',
      'Deliberation: tea old',
      'Deliberation: tea none',
    ]);
  });

  it('cuts to limit after sorting', () => {
    const items = [delib(2, 'tea a', '', 1 * S), delib(3, 'tea b', '', 3 * S), delib(4, 'tea c', '', 2 * S)];
    const hits = searchItems(items, 'tea', { limit: 2, maxMatchesPerHit: 5 }, dna, ICON);
    expect(hits.map((h) => h.assetInfo.name)).toEqual(['Deliberation: tea b', 'Deliberation: tea c']);
    expect(searchItems(items, 'tea', { limit: 0, maxMatchesPerHit: 5 }, dna, ICON)).toEqual([]);
  });

  it('searches a proposal description', () => {
    const [hit] = searchItems([proposalItem(hash(6), 'Plan', 'rent a bus', 2 * S)], 'bus', opts, dna, ICON);
    expect(hit.assetInfo.name).toBe('Proposal: Plan');
    expect(hit.matches).toEqual([{ snippet: { before: 'rent a ', match: 'bus', after: '' }, label: 'Description', timestamp: 2000 }]);
  });

  it('leaves out items that do not match', () => {
    expect(searchItems([delib(2, 'Budget', 'money')], 'venue', opts, dna, ICON)).toEqual([]);
  });
});

describe('lastModifiedOf', () => {
  it('is the newest time of the item and its fields, or undefined', () => {
    expect(lastModifiedOf(delib(2, 'x'))).toBeUndefined();
    const item = deliberationItem(hash(2), 'x', '', undefined, [{ title: 'c', timestamp: 7 * S, comments: [] }], []);
    expect(lastModifiedOf(item)).toBe(7000);
  });
});
