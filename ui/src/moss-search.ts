import type { ActionHash, DnaHash } from '@holochain/client';
import type { SearchHit, SearchMatch, SearchOptions, SearchSnippet } from '@theweave/api';

/**
 * Moss search over the deliberations and proposals of one Converge instance, for
 * `AppletServices.searchAssets` and the legacy `search` in `we.ts`.
 *
 * One hit per deliberation and one per proposal: both are assets that Moss can open.
 * The title is the hit's name, so a match only in the title gives a hit without
 * `matches`. Each other text field gives one match per place the query occurs.
 */

export interface SearchField {
  /** Where the text is, shown by Moss next to the snippet, for example 'Criterion'. */
  label: string;
  text: string;
  /** The action timestamp of the entry that holds the text, in microseconds. */
  timestamp?: number;
}

export interface SearchItem {
  /** The action hash of the Deliberation or Proposal entry: the hash in its WAL. */
  hash: ActionHash;
  kind: 'deliberation' | 'proposal';
  title: string;
  /** The searchable texts outside the title, in the order their matches are listed. */
  fields: SearchField[];
  /** The create action's timestamp in microseconds. These entries are never updated. */
  timestamp?: number;
}

export interface CommentInput {
  comment: string;
  timestamp?: number;
}

export interface CriterionInput {
  title: string;
  timestamp?: number;
  comments: CommentInput[];
}

export interface OutcomeInput {
  title: string;
  description: string;
  timestamp?: number;
}

/** A deliberation as a search item: its description, its criteria with their comments, and its outcomes. */
export function deliberationItem(
  hash: ActionHash,
  title: string,
  description: string,
  timestamp: number | undefined,
  criteria: CriterionInput[],
  outcomes: OutcomeInput[],
): SearchItem {
  const fields: SearchField[] = [{ label: 'Description', text: description, timestamp }];
  for (const c of criteria) {
    fields.push({ label: 'Criterion', text: c.title, timestamp: c.timestamp });
  }
  for (const o of outcomes) {
    fields.push({ label: 'Outcome', text: o.title, timestamp: o.timestamp });
    fields.push({ label: o.title ? `Outcome: ${o.title}` : 'Outcome', text: o.description, timestamp: o.timestamp });
  }
  for (const c of criteria) {
    for (const comment of c.comments) {
      fields.push({ label: 'Comment', text: comment.comment, timestamp: comment.timestamp });
    }
  }
  return { hash, kind: 'deliberation', title, fields, timestamp };
}

/** A proposal as a search item: its description. */
export function proposalItem(
  hash: ActionHash,
  title: string,
  description: string,
  timestamp: number | undefined,
): SearchItem {
  return { hash, kind: 'proposal', title, fields: [{ label: 'Description', text: description, timestamp }], timestamp };
}

/** The name Moss shows for an item, the same as `getAssetInfo` gives. */
export function assetName(item: SearchItem): string {
  return (item.kind === 'deliberation' ? 'Deliberation: ' : 'Proposal: ') + item.title;
}

const RADIUS = 40;

/** Every place where `needle` (lower case) occurs in `text`, ignoring case. */
function occurrences(text: string, needle: string): SearchSnippet[] {
  if (!text || !needle) return [];
  const lower = text.toLowerCase();
  const out: SearchSnippet[] = [];
  let at = lower.indexOf(needle);
  while (at !== -1) {
    const end = at + needle.length;
    out.push({
      before: text.slice(Math.max(0, at - RADIUS), at),
      match: text.slice(at, end),
      after: text.slice(end, end + RADIUS),
    });
    at = lower.indexOf(needle, end);
  }
  return out;
}

function normalize(query: string): string {
  return query.trim().toLowerCase();
}

/** Milliseconds since the epoch from a Holochain timestamp in microseconds. */
export function msOf(timestamp: number | undefined): number | undefined {
  return typeof timestamp === 'number' && Number.isFinite(timestamp) ? Math.floor(timestamp / 1000) : undefined;
}

/** The newest time among the item and the entries its fields come from, in ms. */
export function lastModifiedOf(item: SearchItem): number | undefined {
  let latest = msOf(item.timestamp);
  for (const field of item.fields) {
    const ms = msOf(field.timestamp);
    if (ms !== undefined && (latest === undefined || ms > latest)) latest = ms;
  }
  return latest;
}

function contentMatches(item: SearchItem, needle: string): SearchMatch[] {
  const matches: SearchMatch[] = [];
  for (const field of item.fields) {
    const timestamp = msOf(field.timestamp);
    for (const snippet of occurrences(field.text, needle)) {
      const match: SearchMatch = { snippet, label: field.label };
      if (timestamp !== undefined) match.timestamp = timestamp;
      matches.push(match);
    }
  }
  return matches;
}

/**
 * The items that contain `query`, as Moss search hits: most recent first, items
 * without a time last, at most `options.limit` of them.
 */
export function searchItems(
  items: SearchItem[],
  query: string,
  options: SearchOptions,
  dnaHash: DnaHash,
  iconSrc: string,
): SearchHit[] {
  const needle = normalize(query);
  if (!needle || options.limit <= 0) return [];

  const found: { hit: SearchHit; order: number }[] = [];
  items.forEach((item, order) => {
    const matches = contentMatches(item, needle);
    if (!matches.length && !item.title.toLowerCase().includes(needle)) return;

    const hit: SearchHit = {
      wal: { hrl: [dnaHash, item.hash] },
      assetInfo: { name: assetName(item), icon_src: iconSrc },
    };
    const lastModified = lastModifiedOf(item);
    if (lastModified !== undefined) hit.lastModified = lastModified;
    const kept = matches.slice(0, Math.max(0, options.maxMatchesPerHit));
    if (kept.length) hit.matches = kept;
    if (matches.length > kept.length) hit.matchCount = matches.length;
    found.push({ hit, order });
  });

  found.sort((a, b) => {
    const ta = a.hit.lastModified;
    const tb = b.hit.lastModified;
    if (ta === undefined && tb === undefined) return a.order - b.order;
    if (ta === undefined) return 1;
    if (tb === undefined) return -1;
    return tb - ta || a.order - b.order;
  });
  return found.slice(0, options.limit).map((f) => f.hit);
}
