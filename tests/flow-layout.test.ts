import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { id, Store } from '@acc/db';
import type { CanvasNode } from '@acc/domain';
import { visibleCards } from '../packages/db/src/flow-layout';

const fork = (prompt: string) => ({ request_id: id(), mode: 'fork' as const, prompt });
const centre = (node: CanvasNode) => node.y + node.height / 2;

function quote(store: Store, card: CanvasNode) {
  const exact = card.title;
  const turn = store.appendTurn(card.ref_id, 'human', exact);
  const block = store.snapshot().blocks.find((b) => b.turn_id === turn.id)!;
  return {
    source_block_id: block.id,
    source_content_hash: block.content_hash,
    selector: { type: 'text_range' as const, start_char: 0, end_char: exact.length, exact },
  };
}

describe('canvas flow placement', () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(':memory:');
  });
  afterEach(() => store.close());

  it.each([2, 3])('centres a fork and a merge with %i parallel paths', (count) => {
    const root = {
      ...store.createConversation('Question').node,
      x: -400,
      y: -150,
      size_mode: 'manual' as const,
      width: 850,
      height: 900,
    };
    store.saveNode(root);
    const request = {
      conversation_id: root.ref_id,
      branches: Array.from({ length: count }, (_, i) => fork('Direction ' + i)),
    };
    const paths = store.createForks(request).map(({ node }) => node);
    expect(paths[0].x).toBeGreaterThan(root.x + root.width);
    expect((centre(paths[0]) + centre(paths.at(-1)!)) / 2).toBe(centre(root));
    for (let i = 1; i < count; i++) {
      expect(paths[i].x).toBe(paths[0].x);
      expect(paths[i].y).toBeGreaterThan(paths[i - 1].y + paths[i - 1].height);
    }
    // The rightmost source is deliberately not the first one in the merge.
    const last = { ...paths.at(-1)!, size_mode: 'manual' as const, width: 900 };
    store.saveNode(last);
    const merge = {
      request_id: id(),
      title: 'Synthesis',
      sources: paths.map((node) => quote(store, node)),
    };
    const output = store.mergeSources(merge);
    const cards = visibleCards(store.snapshot());
    expect(cards).toHaveLength(count + 3);
    const hub = cards.find((n) => n.ref_type === 'excerpt')!;
    expect(hub.x).toBeGreaterThan(last.x + last.width);
    expect(hub.y + 32).toBe(centre(root));
    expect(output.node.x).toBeGreaterThan(hub.x + hub.width);
    expect(centre(output.node)).toBe(centre(root));
    expect(cards).toContainEqual(root);
    expect(cards).toContainEqual(last);
    expect(store.createForks(request).at(-1)!.node).toEqual(last);
    expect(store.mergeSources(merge)).toEqual(output);
    expect(visibleCards(store.snapshot())).toEqual(cards);
  });

  it('keeps siblings in order in the nearest gap while respecting a resized obstacle', () => {
    const root = store.createConversation('Start', undefined, { x: 0, y: 0 }).node;
    const obstacle = {
      ...store.createConversation('Obstacle', undefined, { x: 600, y: 300 }).node,
      size_mode: 'manual' as const,
      height: 1100,
    };
    store.saveNode(obstacle);
    const first = fork('First');
    const [a, b] = store.createForks({
      conversation_id: root.ref_id,
      branches: [first, fork('Second')],
    });
    expect(a.node.y + a.node.height).toBeLessThan(b.node.y);
    expect(b.node.y + b.node.height).toBeLessThan(obstacle.y);
    const [, c] = store.createForks({
      conversation_id: root.ref_id,
      branches: [first, fork('Third')],
    });
    expect(c.node.y).toBeGreaterThan(obstacle.y + obstacle.height);
    expect(store.snapshot().nodes).toContainEqual(obstacle);
  });

  it('aligns a selection branch with its source and reuses deleted slots', () => {
    const root = store.createConversation('Question').node;
    const pick = store.createExcerpt({ ...quote(store, root), branch: true });
    const child = pick.branch!.node;
    expect(centre(child)).toBe(centre(root));
    expect(child.x).toBeGreaterThan(pick.node.x + pick.node.width);
    store.setNodeDeleted(child.id, true);
    const replacement = store.branchExcerpt(pick.excerpt.id).node;
    expect(replacement).toMatchObject({ x: child.x, y: child.y });
    const restored = store.setNodeDeleted(child.id, false);
    expect(restored.y).toBeGreaterThan(replacement.y + replacement.height);
  });

  it.each(['detach', 'delete'])(
    'allows space under a grouped excerpt to be reused before %s',
    (action) => {
      const a = store.createConversation('A', undefined, { x: 0, y: -500 }).node;
      const b = store.createConversation('B', undefined, { x: 0, y: 500 }).node;
      const anchor = store.createExcerpt(quote(store, a));
      const { excerpt } = store.addToCollection(anchor.excerpt.id, quote(store, b));
      const memberId = excerpt.collection_source_ids![1];
      const member = store.snapshot().nodes.find((n) => n.ref_id === memberId)!;
      expect(visibleCards(store.snapshot())).not.toContainEqual(member);
      const occupying = store.createConversation('New work', undefined, {
        x: member.x,
        y: member.y,
      }).node;
      expect(occupying.y).toBe(member.y);
      if (action === 'detach') store.removeCollectionSource(excerpt.id, memberId);
      else store.setNodeDeleted(anchor.node.id, true);
      const cards = visibleCards(store.snapshot());
      expect(cards).toContainEqual(occupying);
      expect(cards.find((n) => n.id === member.id)!.y).toBeGreaterThan(
        occupying.y + occupying.height,
      );
    },
  );
});
