import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, exportProject, validateProject, now, id } from '@acc/db';
import { DEFAULT_BUDGET, type ContextSet } from '@acc/domain';
import { compileContext } from '@acc/context-compiler';
import { DemoProvider } from '@acc/model-gateway';
import { createApp } from '../apps/api/src/app';
import { thoughtGraph, thoughtPath } from '../apps/web/src/thought-graph';

function source(store: Store, title: string, text: string) {
  const created = store.createConversation(title);
  const turn = store.appendTurn(created.conversation.id, 'human', text);
  const block = store.snapshot().blocks.find((b) => b.turn_id === turn.id)!;
  return {
    ...created,
    block,
    input: {
      source_block_id: block.id,
      source_content_hash: block.content_hash,
      selector: { type: 'text_range' as const, start_char: 0, end_char: text.length, exact: text },
    },
  };
}
function context(store: Store, conversationId: string): ContextSet {
  return {
    id: id(),
    workspace_id: store.workspace().id,
    conversation_id: conversationId,
    current_node_id: store.snapshot().nodes.find((n) => n.ref_id === conversationId)!.id,
    target_turn_id: null,
    prompt_text: '比較這些觀點',
    selected_node_ids: [],
    pinned_node_ids: [],
    excluded_node_ids: store.workspace().settings.excluded_node_ids,
    budget: DEFAULT_BUDGET,
    policy_version: 'context-policy-0.1',
    graph_snapshot_version: store.workspace().revision,
    status: 'compiled',
    created_at: now(),
  };
}

describe('deliberate thought convergence', () => {
  it('freezes reviewable sources, keeps input isolated, replays safely, and survives restart/export', () => {
    const directory = mkdtempSync(join(tmpdir(), 'thought-merge-'));
    const path = join(directory, 'canvas.sqlite');
    let store = new Store(path);
    try {
      const a = source(store, '體驗', '減少操作，保留方向。');
      const b = source(store, '可靠性', '來源要可回溯。');
      source(store, '不相關', '這是絕不能帶入的內容。');
      const input = {
        request_id: randomUUID(),
        title: '整合設計'.repeat(40),
        sources: [a.input, b.input],
      };
      const merge = store.mergeSources(input);
      expect(merge.node.title).toBe(input.title);
      expect(store.mergeSources(input).node.id).toBe(merge.node.id);
      expect(() => store.mergeSources({ ...input, title: '不同請求' })).toThrow();
      store.appendTurn(a.conversation.id, 'human', '稍後才說的內容');
      const pkg = compileContext(store.snapshot(), context(store, merge.conversation.id));
      expect(pkg.sendable).toBe(true);
      expect(pkg.items.map((i) => i.content)).toEqual(
        expect.arrayContaining([a.input.selector.exact, b.input.selector.exact]),
      );
      expect(JSON.stringify(pkg.items)).not.toContain('絕不能帶入');
      expect(JSON.stringify(pkg.items)).not.toContain('稍後才說');
      expect(pkg.items.filter((i) => i.source_type === 'excerpt')).toHaveLength(2);
      expect(pkg.threads?.filter((t) => t.via === 'merge')).toHaveLength(2);
      expect(validateProject(exportProject(store)).project.snapshot.excerpts).toHaveLength(2);
      store.close();
      store = new Store(path);
      expect(store.mergeSources(input).node.id).toBe(merge.node.id);
      const graph = thoughtGraph(store.snapshot());
      const item = graph.find((t) => t.node.id === merge.node.id)!;
      expect(item.kind).toBe('merge');
      expect(item.parents).toEqual([a.node.id, b.node.id]);
      expect(item.depth).toBe(1);
      expect(thoughtPath(graph, item.node.id)).toEqual(
        new Set([merge.node.id, a.node.id, b.node.id]),
      );
    } finally {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('rolls back every generated card when any source is stale or repeated', () => {
    const store = new Store(':memory:');
    try {
      const a = source(store, 'A', 'one');
      const b = source(store, 'B', 'two');
      const before = store.snapshot();
      expect(() =>
        store.mergeSources({
          request_id: randomUUID(),
          title: 'merge',
          sources: [a.input, { ...b.input, source_content_hash: a.block.content_hash }],
        }),
      ).toThrow();
      expect(store.snapshot()).toEqual(before);
      expect(() =>
        store.mergeSources({
          request_id: randomUUID(),
          title: 'merge',
          sources: [a.input, a.input],
        }),
      ).toThrow();
      expect(store.snapshot()).toEqual(before);
    } finally {
      store.close();
    }
  });
  it('API refuses excluded sources and only creates a provenance-preserving draft', async () => {
    const store = new Store(':memory:');
    const app = createApp(store, new DemoProvider());
    try {
      const a = source(store, 'A', 'one');
      const b = source(store, 'B', 'two');
      const input = { request_id: randomUUID(), title: 'merge', sources: [a.input, b.input] };
      await app.inject({
        method: 'POST',
        url: '/api/context-control',
        payload: { node_id: a.node.id, action: 'exclude' },
      });
      expect(
        (await app.inject({ method: 'POST', url: '/api/merges', payload: input })).statusCode,
      ).toBe(409);
      expect(store.snapshot().excerpts).toHaveLength(0);
      await app.inject({
        method: 'POST',
        url: '/api/context-control',
        payload: { node_id: a.node.id, action: 'restore' },
      });
      const response = await app.inject({ method: 'POST', url: '/api/merges', payload: input });
      expect(response.statusCode).toBe(200);
      const { conversation } = response.json();
      expect(
        store.snapshot().turns.filter((t) => t.conversation_id === conversation.id),
      ).toHaveLength(0);
      const pkg = compileContext(store.snapshot(), context(store, conversation.id));
      expect(pkg.items.filter((i) => i.source_type === 'excerpt')).toHaveLength(2);
      await app.inject({
        method: 'POST',
        url: '/api/context-control',
        payload: { node_id: a.node.id, action: 'exclude' },
      });
      const after = compileContext(store.snapshot(), context(store, conversation.id));
      expect(after.items.some((item) => item.source_block_id === a.block.id)).toBe(false);
      expect(after.items.some((item) => item.source_block_id === b.block.id)).toBe(true);
      expect(after.excluded.some((item) => item.node_id === a.node.id)).toBe(true);
    } finally {
      await app.close();
      store.close();
    }
  });
  it('does not freeze an incomplete response or pretend a hidden source is a new root', () => {
    const store = new Store(':memory:');
    try {
      const a = source(store, 'A', 'original');
      const b = source(store, 'B', 'in progress');
      const turn = store.snapshot().turns.find((t) => t.id === b.block.turn_id)!;
      store.saveTurn({ ...turn, status: 'streaming' });
      const before = store.snapshot();
      expect(() =>
        store.mergeSources({
          request_id: randomUUID(),
          title: 'merge',
          sources: [a.input, b.input],
        }),
      ).toThrow('請等來源內容完成');
      expect(store.snapshot()).toEqual(before);
      const [branch] = store.createForks({
        conversation_id: a.conversation.id,
        branches: [{ request_id: randomUUID(), mode: 'fork', prompt: 'follow up' }],
      });
      store.setNodeDeleted(a.node.id, true);
      const thought = thoughtGraph(store.snapshot()).find((t) => t.node.id === branch.node.id)!;
      expect(thought.kind).toBe('branch');
      expect(thought.parents).toEqual([]);
      expect(thought.outsideSources).toBe(1);
    } finally {
      store.close();
    }
  });
  it('keeps semantic links out of ancestry and handles a diamond without duplicate ancestors', () => {
    const store = new Store(':memory:');
    try {
      const a = source(store, '起點', 'background');
      const [b, c] = store.createForks({
        conversation_id: a.conversation.id,
        branches: ['左', '右'].map((prompt) => ({
          request_id: randomUUID(),
          mode: 'fork' as const,
          prompt,
        })),
      });
      const bt = store.appendTurn(b.conversation.id, 'human', 'left');
      const ct = store.appendTurn(c.conversation.id, 'human', 'right');
      const inputs = [bt, ct].map((turn) => {
        const block = store.snapshot().blocks.find((b) => b.turn_id === turn.id)!;
        return {
          source_block_id: block.id,
          source_content_hash: block.content_hash,
          selector: {
            type: 'text_range' as const,
            start_char: 0,
            end_char: block.text_content!.length,
            exact: block.text_content!,
          },
        };
      });
      const merge = store.mergeSources({
        request_id: randomUUID(),
        title: '收束',
        sources: inputs,
      });
      const unrelated = source(store, '關聯不等於繼承', 'material');
      store.createLink({
        source_node_id: unrelated.node.id,
        target_node_id: a.node.id,
        type: 'related_to',
      });
      const graph = thoughtGraph(store.snapshot());
      expect(graph.find((t) => t.node.id === merge.node.id)?.depth).toBe(2);
      expect(thoughtPath(graph, merge.node.id)).toEqual(
        new Set([a.node.id, b.node.id, c.node.id, merge.node.id]),
      );
      expect(graph.find((t) => t.node.id === unrelated.node.id)?.topic).toBe(unrelated.node.id);
    } finally {
      store.close();
    }
  });
});
