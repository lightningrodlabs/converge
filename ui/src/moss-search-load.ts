import { encodeHashToBase64, type AppClient, type DnaHash } from '@holochain/client';
import type { SearchHit, SearchOptions } from '@theweave/api';
import { decode } from '@msgpack/msgpack';
import { getMyDna } from './util';
import {
  deliberationItem,
  proposalItem,
  searchItems,
  type CriterionInput,
  type OutcomeInput,
  type SearchItem,
} from './moss-search';

/**
 * Loads the deliberations and proposals a Moss search runs over and runs it.
 *
 * - All deliberations come from one `get_all_deliberations` call.
 * - Criteria, proposals and outcomes have no list call that says which deliberation they
 *   belong to (the `all_*` paths for them are never written), so they come from the
 *   per-deliberation list calls the app's own views use, in parallel.
 * - Comments come from `get_criterion_comments_for_criterion`, one list call per
 *   criterion, in parallel: there is no call across criteria.
 * - The loaded items are kept for a short time, so that typing a query does not load
 *   everything again for each keystroke.
 */

const ROLE_NAME = 'converge';
const ZOME_NAME = 'converge';
const CACHE_MS = 30_000;

let cache: { key: string; at: number; items: Promise<SearchItem[]> } | undefined;

function call<T>(client: AppClient, fn_name: string, payload: unknown): Promise<T> {
  return client.callZome({ role_name: ROLE_NAME, zome_name: ZOME_NAME, fn_name, payload }) as Promise<T>;
}

/** The records of a list call, or none when the call fails. */
async function list(client: AppClient, fn_name: string, payload: unknown): Promise<any[]> {
  try {
    return (await call<any[]>(client, fn_name, payload)) ?? [];
  } catch (e) {
    console.warn(`Moss search: ${fn_name} failed`, e);
    return [];
  }
}

function decodeEntry(record: any): any {
  const entry = record?.entry?.Present?.entry;
  return entry ? decode(entry) : undefined;
}

/** The action timestamp (µs) of a record, for the 0.7 action shape and the older flat one. */
function timestampOf(record: any): number | undefined {
  const content = record?.signed_action?.hashed?.content;
  const ts = content?.header?.timestamp ?? content?.timestamp;
  return typeof ts === 'number' ? ts : undefined;
}

function hashOf(record: any) {
  return record.signed_action.hashed.hash;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

async function loadItems(client: AppClient): Promise<SearchItem[]> {
  const deliberations = await list(client, 'get_all_deliberations', null);
  const proposals = new Map<string, SearchItem>();

  const items = await Promise.all(deliberations.map(async (record): Promise<SearchItem | undefined> => {
    const deliberation = decodeEntry(record);
    if (!deliberation) return undefined;
    const hash = hashOf(record);
    const [criteriaRecords, proposalRecords, outcomeRecords] = await Promise.all([
      list(client, 'get_criteria_for_deliberation', hash),
      list(client, 'get_proposals_for_deliberation', hash),
      list(client, 'get_outcomes_for_deliberation', hash),
    ]);

    const criteria: CriterionInput[] = await Promise.all(criteriaRecords.map(async (r) => {
      const comments = await list(client, 'get_criterion_comments_for_criterion', hashOf(r));
      return {
        title: text(decodeEntry(r)?.title),
        timestamp: timestampOf(r),
        comments: comments.map((c) => ({ comment: text(decodeEntry(c)?.comment), timestamp: timestampOf(c) })),
      };
    }));
    const outcomes: OutcomeInput[] = outcomeRecords.map((r) => {
      const outcome = decodeEntry(r);
      return { title: text(outcome?.title), description: text(outcome?.description), timestamp: timestampOf(r) };
    });
    for (const r of proposalRecords) {
      const proposal = decodeEntry(r);
      if (!proposal) continue;
      const key = encodeHashToBase64(hashOf(r));
      if (!proposals.has(key)) {
        proposals.set(key, proposalItem(hashOf(r), text(proposal.title), text(proposal.description), timestampOf(r)));
      }
    }

    return deliberationItem(
      hash,
      text(deliberation.title),
      text(deliberation.description),
      timestampOf(record),
      criteria,
      outcomes,
    );
  }));

  return [...items.filter((i): i is SearchItem => !!i), ...proposals.values()];
}

function itemsFor(client: AppClient, dnaHash: DnaHash): Promise<SearchItem[]> {
  const key = encodeHashToBase64(dnaHash);
  const now = Date.now();
  if (!cache || cache.key !== key || now - cache.at > CACHE_MS) {
    const items = loadItems(client);
    cache = { key, at: now, items };
    items.catch(() => {
      if (cache?.items === items) cache = undefined;
    });
  }
  return cache.items;
}

export async function loadAndSearch(
  client: AppClient,
  query: string,
  options: SearchOptions,
  iconSrc: string,
): Promise<SearchHit[]> {
  if (!query.trim()) return [];
  const dnaHash = await getMyDna(ROLE_NAME, client);
  const items = await itemsFor(client, dnaHash);
  return searchItems(items, query, options, dnaHash, iconSrc);
}
