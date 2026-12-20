import { randomUUID } from 'node:crypto';
import { describe, expect, it, onTestFinished } from 'vitest';
import { Store, exportProject, importProject, previewProject, validateProject } from '@acc/db';
import { projectChecksum } from '../packages/db/src/project';
import {
  ConversationSummarySchema,
  DEFAULT_BUDGET,
  type ProjectFile,
  modelInput,
} from '@acc/domain';
import { DemoProvider } from '@acc/model-gateway';
import { createApp } from '../apps/api/src/app';

const budget = { ...DEFAULT_BUDGET, target_context_tokens: 2000 };

function setup() {
  const store = new Store(':memory:');
  const app = createApp(store, new DemoProvider());
  onTestFinished(async () => {
    await app.close();
    store.close();
  });
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  return { store, post };
}

async function populated(network = false) {
  const { store, post } = setup();
  const root = store.createConversation('Long thread');
  const conversation_id = root.conversation.id;
  for (let i = 0; i < 6; i++)
    store.appendTurn(conversation_id, 'human', `Message ${i}: ${'detail '.repeat(120)}`);
  const created = await post('/api/summaries', { request_id: randomUUID(), conversation_id });
  expect(created.statusCode).toBe(200);
  const summaryId = created.json().block.id as string;
  const request = {
    request_id: randomUUID(),
    conversation_id,
    prompt: 'Continue',
    selected_node_ids: [],
    budget,
  };
  const result = network
    ? await post('/api/network', { ...request, count: 2 })
    : await post('/api/send', request);
  expect(result.body).toContain('"type":"complete"');
  const items = store
    .snapshot()
    .packages.flatMap((pkg) => pkg.items.filter((item) => item.compressed));
  expect(items.length).toBe(network ? 3 : 1);
  for (const item of items) {
    expect(item.source_id).toBe(summaryId);
    expect(item.summarized_block_ids).toHaveLength(6);
  }
  return { store, root, summaryId };
}

describe('backups of compressed context', () => {
  it('round-trips the exact summary and frozen inputs in planning and both forks', async () => {
    const { store } = await populated(true);
    const target = setup();
    const file = exportProject(store);
    importProject(target.store, file, previewProject(target.store, file).current);
    const restored = exportProject(target.store);
    expect(restored.snapshot.packages).toEqual(file.snapshot.packages);
    expect(restored.snapshot.blocks).toEqual(file.snapshot.blocks);
    expect(restored.snapshot.context_sets).toEqual(file.snapshot.context_sets);
  });

  it('keeps historical packages after exclusion, deletion or discard without reviving the summary', async () => {
    const { store, root, summaryId } = await populated();
    const first = store.snapshot().blocks[0];
    const quote = store.createExcerpt({
      source_block_id: first.id,
      source_content_hash: first.content_hash,
      selector: { type: 'text_range', start_char: 0, end_char: 9, exact: 'Message 0' },
    });
    const w = store.workspace();
    store.saveWorkspace({ ...w, settings: { ...w.settings, excluded_node_ids: [quote.node.id] } });
    const historical = store.snapshot().packages;
    const target = setup();
    const check = async () => {
      const file = exportProject(store);
      importProject(target.store, file, previewProject(target.store, file).current);
      expect(target.store.snapshot().packages).toEqual(historical);
      const next = await target.post('/api/compile', {
        conversation_id: root.conversation.id,
        prompt: 'Continue',
        selected_node_ids: [],
        budget,
      });
      expect(next.statusCode).toBe(200);
      expect(modelInput(next.json().package)).not.toContain('"compressed":true');
    };
    await check();
    store.saveWorkspace(w);
    store.setNodeDeleted(quote.node.id, true);
    await check();
    store.setNodeDeleted(quote.node.id, false);
    store.discardSummary(summaryId);
    await check();
  });

  it('rejects re-signed changes to the summary, its provenance or the claimed compressed item', async () => {
    const { store, root, summaryId } = await populated();
    const file = exportProject(store);
    function tamper(change: (snapshot: ProjectFile['snapshot']) => void) {
      const { snapshot, ...rest } = structuredClone(file);
      change(snapshot);
      const { checksum: _checksum, ...payload } = { ...rest, snapshot };
      void _checksum;
      expect(() => validateProject({ ...payload, checksum: projectChecksum(payload) })).toThrow();
    }
    const item = (s: ProjectFile['snapshot']) =>
      s.packages.flatMap((pkg) => pkg.items).find((i) => i.compressed)!;
    tamper((s) => {
      item(s).content = 'replacement';
    });
    tamper((s) => {
      item(s).sequence = 99;
    });
    tamper((s) => {
      item(s).actor = 'human';
    });
    tamper((s) => {
      item(s).thread_id = s.conversations[1].id;
    });
    tamper((s) => {
      item(s).source_id = s.blocks[0].id;
    });
    tamper((s) => {
      item(s).summarized_block_ids!.reverse();
    });
    tamper((s) => {
      delete item(s).summarized_block_ids;
    });
    tamper((s) => {
      s.context_sets.at(-1)!.excluded_node_ids.push(root.node.id);
    });
    tamper((s) => {
      const block = s.blocks.find((b) => b.id === summaryId)!;
      const summary = ConversationSummarySchema.parse(block.structured_data?.summary);
      summary.source_content_hashes[0] = summary.source_content_hashes[1];
      block.structured_data = { summary };
    });
    tamper((s) => {
      // Both the item and the metadata agree, but contradict the original sealed input.
      const block = s.blocks.find((b) => b.id === summaryId)!;
      const summary = ConversationSummarySchema.parse(block.structured_data?.summary);
      summary.source_block_ids.pop();
      summary.source_content_hashes.pop();
      item(s).summarized_block_ids!.pop();
      block.structured_data = { summary };
    });
  });
});
