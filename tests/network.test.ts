import { randomUUID } from 'node:crypto';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Store, exportProject, validateProject } from '@acc/db';
import { type Answer, DEFAULT_BUDGET, modelInput, networkStep } from '@acc/domain';
import { DemoProvider, type ModelProvider } from '@acc/model-gateway';
import { createApp } from '../apps/api/src/app';

function answer(text: string): Answer {
  return { answer: text, used_source_ids: [], suggested_graph_updates: [] };
}

function plan(): Answer {
  return {
    ...answer('Compare the cost of the change with the accessibility benefits.'),
    suggested_graph_updates: ['Cost', 'Accessibility'].map((title) => ({
      type: 'idea',
      title,
      prompt: `What are the trade-offs for ${title}?`,
      reason: 'A separate constraint on the decision.',
      source_ids: [],
    })),
  };
}

function setup(demo = false) {
  const store = new Store(':memory:');
  const generate = vi.fn<ModelProvider['generate']>();
  const app = createApp(
    store,
    demo ? new DemoProvider() : { name: 'controlled', model: 'test', generate },
  );
  onTestFinished(async () => {
    await app.close();
    store.close();
  });
  const root = store.createConversation('Station access');
  const input = {
    request_id: randomUUID(),
    conversation_id: root.conversation.id,
    prompt: 'Should the station install a second lift?',
    selected_node_ids: [] as string[],
    count: 2,
  };
  const send = () => app.inject({ method: 'POST', url: '/api/network', payload: input });
  return { app, store, input, root, send, generate };
}

function events(body: string) {
  return body
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

describe('one round of network thinking', () => {
  it('explores independently and grounds the synthesis in exact answer excerpts with durable provenance', async () => {
    const { root, store, input, send, generate } = setup();
    const unrelated = store.createConversation('Other work');
    store.appendTurn(unrelated.conversation.id, 'human', 'Not in this round');
    const results = ['Cost estimate: €75k.', 'An alternative route helps during maintenance.'];
    generate
      .mockResolvedValueOnce(plan())
      .mockResolvedValueOnce(answer(results[0]))
      .mockResolvedValueOnce(answer(results[1]))
      .mockImplementationOnce(async (pkg) => ({
        ...answer('Compare the estimate with the cost of downtime.'),
        used_source_ids: pkg.items.map((i) => i.source_id),
      }));

    const response = await send();
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/x-ndjson');
    const stream = events(response.body);
    expect(stream[0].type).toBe('planning');
    const branches = stream.find((e) => e.type === 'branches').branches;
    expect(branches).toHaveLength(2);
    const synthesis = stream.find((e) => e.type === 'synthesis');
    expect(stream.at(-1)).toMatchObject({ ...synthesis, type: 'complete' });
    expect(generate).toHaveBeenCalledTimes(4);
    const packages = generate.mock.calls.map(([pkg, , , tools]) => {
      expect(tools).toBeUndefined();
      expect(modelInput(pkg)).not.toContain('Not in this round');
      return pkg;
    });
    for (const pkg of packages.slice(1, 3)) {
      for (const result of results) expect(modelInput(pkg)).not.toContain(result);
    }
    expect(packages.map((pkg) => networkStep(pkg.context_set_id)?.stage)).toEqual([
      'planning',
      'branch',
      'branch',
      'synthesis',
    ]);
    for (const pkg of packages.slice(1)) {
      expect(
        pkg.items.some((item) => item.content === input.prompt && item.actor === 'human'),
      ).toBe(true);
    }

    const saved = validateProject(exportProject(store)).project.snapshot;
    const humanTurns = saved.turns.filter(
      (turn) => turn.actor === 'human' && turn.conversation_id !== unrelated.conversation.id,
    );
    expect(humanTurns).toHaveLength(1);
    expect(saved.turns.filter((turn) => turn.actor === 'system')).toHaveLength(3);
    expect(saved.nodes.find((node) => node.id === synthesis.node_id)?.created_by).toBe('ai');
    expect(saved.excerpts.every((excerpt) => excerpt.created_by === 'ai')).toBe(true);
    expect(saved.blocks.find((b) => b.turn_id === humanTurns[0].id)?.text_content).toBe(
      input.prompt,
    );
    for (const pkg of packages) {
      const turn = saved.turns.find((t) => t.input_context_set_id === pkg.context_set_id);
      expect(turn).toMatchObject({ status: 'complete', actor: 'assistant' });
      expect(saved.packages.find((p) => p.context_set_id === pkg.context_set_id)).toEqual(pkg);
    }
    const excerpts = packages[3].items.filter((item) => item.source_type === 'excerpt');
    expect(excerpts.map((i) => i.content).sort()).toEqual([...results].sort());
    for (const branch of branches) {
      const { node_id, conversation_id } = branch;
      expect(saved.nodes.find((n) => n.id === node_id)).toMatchObject({
        ref_id: conversation_id,
        created_by: 'ai',
      });
      expect(
        saved.conversations.find((c) => c.id === conversation_id)?.fork_origin?.conversation_id,
      ).toBe(root.conversation.id);
      const source = excerpts.find((i) => i.thread_id === conversation_id)!;
      const block = saved.blocks.find((b) => b.id === source.source_block_id)!;
      expect(saved.excerpts.find((e) => e.id === source.source_id)).toMatchObject({
        source_block_id: block.id,
        snapshot_text: block.text_content,
        source_content_hash: block.content_hash,
      });
      expect(stream).toContainEqual(
        expect.objectContaining({
          type: 'branch',
          status: 'complete',
          node_id,
          turn_id: block.turn_id,
        }),
      );
    }
    expect((await send()).statusCode).toBe(409);
    expect(generate).toHaveBeenCalledTimes(4);
    expect(store.snapshot()).toEqual(saved);
  });

  it('runs a bounded three-way demo and rejects an unsupported count before starting', async () => {
    const { input, store, send } = setup(true);
    input.count = 4;
    expect((await send()).statusCode).toBe(400);
    expect(store.snapshot().turns).toHaveLength(0);
    input.count = 3;
    const stream = events((await send()).body);
    expect(stream.at(-1).type).toBe('complete');
    const saved = store.snapshot();
    expect(saved.conversations.filter((c) => c.fork_origin)).toHaveLength(3);
    expect(saved.turns.filter((turn) => turn.model_provider === 'demo')).toHaveLength(5);
    expect(saved.blocks.find((b) => b.turn_id === stream.at(-1).turn_id)?.text_content).toMatch(
      /演示|示範|示范/,
    );
  });

  it('rejects invented source IDs from a planner before creating any child', async () => {
    const { store, generate, send } = setup();
    const invalid = plan();
    invalid.suggested_graph_updates[0].source_ids.push('invented-source');
    generate.mockResolvedValueOnce(invalid);
    expect(events((await send()).body).at(-1).type).toBe('error');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(store.snapshot().nodes).toHaveLength(1);
    expect(store.snapshot().turns.some((t) => t.status === 'streaming')).toBe(false);
  });

  it('rejects duplicate directions before saving the plan', async () => {
    const { store, generate, send } = setup();
    const invalid = plan();
    invalid.suggested_graph_updates[1] = invalid.suggested_graph_updates[0];
    generate.mockResolvedValueOnce(invalid);
    expect(events((await send()).body).at(-1)).toMatchObject({
      type: 'error',
      code: 'invalid_plan',
    });
    expect(store.snapshot().nodes).toHaveLength(1);
    expect(store.snapshot().turns.at(-1)?.suggested_graph_updates).toEqual([]);
  });

  it('keeps edits made during planning out of the automatic follow-ups', async () => {
    const { store, input, generate, send } = setup();
    const note = store.createNote({ request_id: randomUUID(), text: 'Initial version' });
    input.selected_node_ids = [note.node.id];
    generate.mockImplementationOnce(async () => {
      store.editNote(note.node.id, { text: 'New unrelated information' });
      return plan();
    });
    expect(events((await send()).body).at(-1)).toMatchObject({
      type: 'error',
      code: 'changed_context_policy',
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(store.snapshot().conversations.some((c) => c.fork_origin)).toBe(false);
    expect(store.snapshot().turns.some((t) => t.status === 'streaming')).toBe(false);
  });

  it('does not forward a plan derived from a newly excluded source', async () => {
    const { app, input, store, generate, send } = setup();
    const note = store.createNote({ request_id: randomUUID(), text: 'Restricted budget' });
    input.selected_node_ids = [note.node.id];
    generate.mockImplementationOnce(async () => {
      await app.inject({
        method: 'POST',
        url: '/api/context-control',
        payload: { node_id: note.node.id, action: 'exclude' },
      });
      return plan();
    });
    const stream = events((await send()).body);
    expect(modelInput(generate.mock.calls[0][0])).toContain('Restricted budget');
    expect(stream.at(-1).type).toBe('error');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(store.snapshot().turns.some((turn) => turn.status === 'streaming')).toBe(false);
  });

  it('stops before merging when a branch is excluded during generation', async () => {
    const { app, store, generate, send } = setup();
    generate
      .mockResolvedValueOnce(plan())
      .mockImplementationOnce(async () => {
        const branch = store.snapshot().nodes.find((node) => node.created_by === 'ai')!;
        await app.inject({
          method: 'POST',
          url: '/api/context-control',
          payload: { node_id: branch.id, action: 'exclude' },
        });
        return answer('Sensitive analysis');
      })
      .mockResolvedValueOnce(answer('Independent analysis'));
    const stream = events((await send()).body);
    expect(stream.at(-1)).toMatchObject({ type: 'error', code: 'changed_context_policy' });
    expect(generate).toHaveBeenCalledTimes(3);
    expect(store.snapshot().excerpts).toHaveLength(0);
  });

  it('withholds derived questions, titles and synthesis when an uncited source is excluded later', async () => {
    const { app, input, store, generate, send } = setup();
    const note = store.createNote({ request_id: randomUUID(), text: 'Sensitive note' });
    input.selected_node_ids = [note.node.id];
    generate
      .mockResolvedValueOnce(plan())
      .mockResolvedValueOnce(answer('Confidential costs'))
      .mockResolvedValueOnce(answer('Confidential benefits'))
      .mockResolvedValueOnce(answer('Confidential conclusion'));
    const stream = events((await send()).body);
    expect(stream.at(-1).type).toBe('complete');
    await app.inject({
      method: 'POST',
      url: '/api/context-control',
      payload: { node_id: note.node.id, action: 'exclude' },
    });
    for (const conversation of store
      .snapshot()
      .conversations.filter((c) => c.fork_origin || c.branch_origin_excerpt_id)) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/compile',
        payload: {
          conversation_id: conversation.id,
          prompt: 'Continue',
          selected_node_ids: [],
        },
      });
      const pkg = response.json().package;
      expect(pkg.sendable).toBe(true);
      expect(modelInput(pkg)).not.toMatch(
        /confidential|sensitive note|cost|accessibility|trade-offs/i,
      );
    }
  });

  it('rolls back a merge that cannot fit all exact excerpts in the budget', async () => {
    const { store, generate, send } = setup();
    generate
      .mockResolvedValueOnce(plan())
      .mockResolvedValueOnce(answer('x'.repeat(DEFAULT_BUDGET.target_context_tokens)))
      .mockResolvedValueOnce(answer('y'.repeat(DEFAULT_BUDGET.target_context_tokens)));
    expect(events((await send()).body).at(-1)).toMatchObject({
      type: 'error',
      code: 'context_blocked',
    });
    expect(generate).toHaveBeenCalledTimes(3);
    const saved = validateProject(exportProject(store)).project.snapshot;
    expect(saved.excerpts).toHaveLength(0);
    expect(
      saved.turns.filter((t) => t.status === 'complete' && t.actor === 'assistant'),
    ).toHaveLength(3);
    expect(saved.packages).toHaveLength(3);
  });

  it('cancels the active round by turn ID, rejects replay, and ignores a late completion', async () => {
    const { app, store, generate, send } = setup();
    generate
      .mockResolvedValueOnce(plan())
      .mockResolvedValueOnce(answer('One'))
      .mockResolvedValueOnce(answer('Two'))
      .mockImplementationOnce(async () => {
        const turn = store.snapshot().turns.find((t) => t.status === 'streaming')!;
        const result = await app.inject({
          method: 'POST',
          url: `/api/answers/${turn.id}/cancel`,
          payload: {},
        });
        expect(result.json()).toMatchObject({ already_finished: false });
        return answer('Too late');
      });
    const stream = events((await send()).body);
    expect(stream.at(-1)).toMatchObject({ type: 'error', code: 'generation_cancelled' });
    const saved = validateProject(exportProject(store)).project.snapshot;
    expect(saved.excerpts).toHaveLength(2);
    expect(saved.blocks.some((block) => block.text_content === 'Too late')).toBe(false);
    const failed = saved.turns.find((turn) => turn.status === 'error')!;
    expect(
      (await app.inject({ method: 'POST', url: '/api/retry', payload: { turn_id: failed.id } }))
        .statusCode,
    ).toBe(409);
    expect((await send()).statusCode).toBe(409);
    expect(generate).toHaveBeenCalledTimes(4);
  });

  it('retains successful work and skips synthesis when one answer failed', async () => {
    const { store, generate, send } = setup();
    generate
      .mockResolvedValueOnce(plan())
      .mockResolvedValueOnce(answer('Verified cost estimate'))
      .mockRejectedValueOnce(new Error('Private provider diagnostics'));
    const response = await send();
    expect(response.body).not.toContain('Private provider diagnostics');
    const stream = events(response.body);
    expect(stream.at(-1).type).toBe('error');
    expect(stream.some((e) => e.type === 'synthesis')).toBe(false);
    expect(generate).toHaveBeenCalledTimes(3);
    const saved = validateProject(exportProject(store)).project.snapshot;
    expect(saved.blocks.some((b) => b.text_content === 'Verified cost estimate')).toBe(true);
    expect(saved.turns.filter((t) => t.status === 'error')).toHaveLength(1);
    expect(saved.excerpts).toHaveLength(0);
  });

  it('stops both in-flight branches when the client disconnects', async () => {
    const { app, input, store, generate } = setup();
    generate.mockResolvedValueOnce(plan()).mockImplementation(
      (_pkg, _draft, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const client = new AbortController();
    try {
      const response = await fetch(address + '/api/network', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: client.signal,
        body: JSON.stringify(input),
      });
      expect(response.status).toBe(200);
      await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(3));
      client.abort();
      await vi.waitFor(() =>
        expect(store.snapshot().turns.some((t) => t.status === 'streaming')).toBe(false),
      );
      for (const call of generate.mock.calls.slice(1)) expect(call[2]?.aborted).toBe(true);
      expect(generate).toHaveBeenCalledTimes(3);
      expect(store.snapshot().excerpts).toHaveLength(0);
    } finally {
      client.abort();
      app.server.closeAllConnections();
    }
  });
});
