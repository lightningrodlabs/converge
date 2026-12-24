import { assert, test } from 'vitest';
import { runScenario } from '@holochain-open-dev/tryorama';
import { ActionHash, Record, encodeHashToBase64 } from '@holochain/client';

import { appletServices } from '../../ui/src/we';
import { expectSearchContract } from './weave-test-kit/expect-search-contract';

// Runs the tool's own Moss search (ui/src/we.ts and its loader) over records that a real
// conductor returns. The unit tests in ui/ give the search hand-built items, so they
// cannot see a loader that reads a wrong field or a time in the wrong unit.
test('Moss search over real records follows the search contract', async () => {
  await runScenario(async (scenario) => {
    const startedAt = Date.now();
    const appSource = { appBundleSource: { type: 'path' as const, value: process.cwd() + '/../workdir/converge.happ' } };
    const alice = await scenario.addPlayerWithApp(appSource);
    const cell = alice.cells[0];
    const dnaHash = cell.cell_id[0];
    const call = <T>(fn_name: string, payload: unknown): Promise<T> =>
      cell.callZome({ zome_name: 'converge', fn_name, payload });
    const hashOf = (record: Record): ActionHash => record.signed_action.hashed.hash;

    // The same calls that publish.ts, CreateCriterion.svelte, CreateOutcome.svelte and
    // CreateCriterionComment.svelte make.
    const deliberation = async (title: string, description: string) =>
      hashOf(await call<Record>('create_deliberation', { title, description, settings: '{}' }));
    const proposal = async (title: string, description: string, on: ActionHash) =>
      hashOf(await call<Record>('create_proposal', { proposal: { title, description }, deliberation: on }));

    // The query word is only in the title: a hit without matches.
    const crossing = await deliberation('Zebra crossing', 'A safer road');

    // The query word is in the description, a criterion, an outcome's title and description,
    // and (below) a comment.
    const park = await deliberation('Park plan', 'A home for the zebra');
    const criterion = hashOf(
      await call<Record>('create_criterion', { criterion: { title: 'Good for a zebra' }, deliberation: park }),
    );
    await call('create_outcome', {
      outcome: { title: 'Zebra enclosure', description: 'Build the zebra a fence', outcome_attachment: '', proposal: null },
      deliberation: park,
    });

    // Proposals are hits of their own. The query word is in the description of one and the title of the other.
    const fence = await proposal('Fence', 'A zebra-proof fence', park);
    const stripes = await proposal('Zebra stripes', 'Paint the road', crossing);

    // Items that must not match: no query word, and deleted.
    const budget = await deliberation('Budget', 'Money');
    const pond = await proposal('Pond', 'Water', budget);
    const deleted = await deliberation('Zebra deleted', 'A zebra that is gone');
    await call('delete_deliberation', deleted);
    const dropped = await proposal('Zebra dropped', 'A zebra that was dropped', park);
    await call('delete_proposal', dropped);

    // A comment, written last, makes the park plan the most recent hit.
    await call('create_criterion_comment', {
      criterion_comment: {
        comment: 'The zebra needs shade',
        comment_reference: null,
        objection_reference: null,
        alternative_reference: null,
        author: cell.cell_id[1],
        created: Date.now(),
      },
      criterion_hash: criterion,
    });

    const proposals = [fence, stripes].map(encodeHashToBase64);
    const hits = await expectSearchContract({
      services: appletServices,
      client: alice.appWs,
      query: 'zebra',
      dnaHash,
      startedAt,
      expected: [
        { hash: crossing, name: 'Deliberation: Zebra crossing' },
        { hash: park, name: 'Deliberation: Park plan', matches: ['zebra'] },
        { hash: fence, name: 'Proposal: Fence', matches: ['zebra'] },
        { hash: stripes, name: 'Proposal: Zebra stripes' },
      ],
      absent: [budget, pond, deleted, dropped],
      order: [park, stripes, fence, crossing],
      recordInfoFor: (hash) => ({
        roleName: 'converge',
        integrityZomeName: 'converge_integrity',
        entryType: proposals.includes(encodeHashToBase64(hash)) ? 'proposal' : 'deliberation',
      }),
    });

    const labels = (hit: any) => (hit.matches ?? []).map((m: any) => m.label);
    assert.deepEqual(labels(hits[0]), ['Description', 'Criterion', 'Outcome', 'Outcome: Zebra enclosure', 'Comment']);
    assert.ok(
      hits[0].matches.every((m: any) => m.timestamp !== undefined),
      'each match of the park plan has a time',
    );
    assert.deepEqual(labels(hits[2]), ['Description'], 'the fence proposal matches in its description');
    assert.equal(hits[1].matches ?? undefined, undefined, 'a title-only proposal hit has no matches');
    assert.equal(hits[3].matches ?? undefined, undefined, 'a title-only deliberation hit has no matches');
  });
});
