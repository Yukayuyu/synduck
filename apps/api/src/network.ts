import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import { excludedSources } from '@acc/context-compiler';
import { id, type Store } from '@acc/db';
import {
  DomainError,
  NetworkRequestSchema,
  type Answer,
  type CompileRequestSchema,
  type ContextSet,
  type GraphSnapshot,
  type NetworkEvent,
} from '@acc/domain';
import { validateAnswer, type ModelProvider } from '@acc/model-gateway';
import type { CanvasRegistry } from './canvases';

type Input = z.infer<typeof NetworkRequestSchema>;
type Job = ReturnType<Store['beginAnswer']>;
type Compile = (
  input: z.infer<typeof CompileRequestSchema>,
  contextId: string,
) => { context_set: ContextSet };

const planningPrompt = ({ count, prompt }: Input) =>
  [
    `Propose exactly ${count} distinct directions to investigate this question in parallel.`,
    'In answer give a short overview of the plan. In suggested_graph_updates return one idea per direction, each with a short title, a focused self-contained question in prompt, a reason and relevant source_ids (empty if none). Do not request tools or actions.',
    'Use the language of the original question throughout.',
    prompt,
  ].join('\n\n');
const synthesisQuestion = '綜合各分支的結果，回答原始問題。';
const synthesisPrompt = (questionId: string) =>
  `Answer the original human question (source_id ${questionId}) in its language. Weigh the independent answers quoted from the branches. Resolve disagreements where possible, identify remaining uncertainty, and give a concrete recommendation when appropriate. Do not propose more branches.`;

function directions(answer: Answer, count: number) {
  const ideas = answer.suggested_graph_updates.filter((item) => item.type === 'idea');
  const distinct = (values: string[]) =>
    new Set(values.map((value) => value.trim().replace(/\s+/g, ' ').toLowerCase())).size === count;
  if (
    ideas.length !== count ||
    answer.suggested_graph_updates.length !== count ||
    ideas.some(({ title, prompt }) => !title.trim() || !prompt.trim()) ||
    !distinct(ideas.map((idea) => idea.title)) ||
    !distinct(ideas.map((idea) => idea.prompt))
  )
    throw new DomainError('invalid_plan', '模型未提供足夠且不同的分支問題，已停止。');
  return ideas.map(({ title, prompt }) => ({ title: title.trim(), prompt: prompt.trim() }));
}

function blockFor(snapshot: GraphSnapshot, turnId: string | null) {
  const block = snapshot.blocks.find((b) => b.turn_id === turnId);
  if (!block?.text_content) throw new DomainError('missing_source', '找不到這一輪的完整來源。');
  return { ...block, text_content: block.text_content };
}

// This is one bounded round on one model. All graph writes are deterministic
// forks/merges from validated answers. Each stage claims its entire batch in
// a transaction, and no database transaction spans a provider call.
export function registerNetwork(
  app: FastifyInstance,
  canvases: CanvasRegistry,
  provider: ModelProvider,
  liveAnswers: Map<string, AbortController>,
  compile: Compile,
) {
  app.post('/api/network', async (request, reply) => {
    const input = NetworkRequestSchema.parse(request.body);
    const canvasId = canvases.currentId;
    const store = canvases.get(canvasId);
    const name = provider.name;
    const model = provider.model;
    const prefix = `network-${input.request_id}-`;
    const controller = new AbortController();
    const { signal } = controller;
    const key = (job: Job) => JSON.stringify([canvasId, job.turn.id]);
    const jobs: Job[] = [];
    const initial = store.snapshot();
    const sourceIds = new Set(initial.blocks.map((block) => block.id));
    const settings = initial.workspace.settings;
    if (initial.context_sets.some((set) => set.id.startsWith(prefix)))
      throw new DomainError('already_used', '這一輪已經處理，請勿重複提交。', 409);

    const begin = (stage: string, conversation_id: string, prompt: string, text: string) => {
      if (prompt.length > 32000)
        throw new DomainError('context_blocked', '請縮短問題，為分支規劃保留空間。', 422);
      const { context_set: set } = compile(
        {
          conversation_id,
          prompt,
          selected_node_ids: input.selected_node_ids,
          budget: input.budget,
        },
        prefix + stage,
      );
      if (set.excluded_node_ids.includes(set.current_node_id))
        throw new DomainError('context_blocked', '請先恢復已排除的對話。', 409);
      const job = store.beginAnswer(set.id, name, model || 'unconfigured', {
        actor: stage === 'planning' ? 'human' : 'system',
        text,
      });
      // A newly edited note or a simultaneous reply on a pinned thread
      // cannot join the round after it has started.
      if (job.pkg.items.some((item) => !sourceIds.has(item.source_block_id)))
        throw new DomainError('changed_context_policy', '有新的來源加入，請確認上下文後重新提問。');
      return job;
    };
    const plan = store.transaction(() =>
      begin('planning', input.conversation_id, planningPrompt(input), input.prompt),
    );
    const track = (job: Job) => {
      jobs.push(job);
      liveAnswers.set(key(job), controller);
    };
    track(plan);
    const disconnected = () => controller.abort();
    request.raw.once('aborted', disconnected);
    reply.raw.once('close', disconnected);
    const cancelled = new Promise<null>((resolve) => {
      signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    const emit = (event: NetworkEvent) => {
      if (!reply.raw.destroyed) reply.raw.write(`${JSON.stringify(event)}\n`);
    };
    const failure = (error: unknown) =>
      signal.aborted
        ? new DomainError('generation_cancelled', '已停止網狀思考，完成的回答已保留。')
        : error instanceof DomainError
          ? error
          : new DomainError('generation_failed', '生成失敗，完成的回答已保留。');
    const generate = async (job: Job) => {
      signal.throwIfAborted();
      // Never pass local tools, provider diagnostics, or unvalidated drafts on.
      let raw: Answer | null;
      try {
        raw = await Promise.race([provider.generate(job.pkg, undefined, signal), cancelled]);
      } catch {
        throw new DomainError('generation_failed', '模型未完成回答，請檢查模型設定或稍後再試。');
      }
      signal.throwIfAborted();
      const answer = validateAnswer(raw, job.pkg);
      if (!answer.answer.trim())
        throw new DomainError('invalid_model_output', '模型未提供有效的回答。');
      return answer;
    };

    // Exclusion is transitive through immutable packages, including sources
    // the model did not cite. Re-check immediately before each new batch.
    const checkSources = () => {
      signal.throwIfAborted();
      const s = store.snapshot();
      const current = s.workspace.settings;
      const excluded = excludedSources(s, current.excluded_node_ids);
      const superseded = new Set(
        s.edges
          .filter(
            (edge) =>
              edge.edge_class === 'semantic' && edge.confirmed && edge.type === 'supersedes',
          )
          .map((edge) => edge.target_node_id),
      );
      if (
        provider.name !== name ||
        provider.model !== model ||
        JSON.stringify(settings.pinned_node_ids) !== JSON.stringify(current.pinned_node_ids) ||
        JSON.stringify(settings.excluded_node_ids) !== JSON.stringify(current.excluded_node_ids) ||
        jobs.some(({ turn, pkg }) => {
          const node = s.nodes.find(
            (n) => n.ref_type === 'conversation' && n.ref_id === turn.conversation_id,
          );
          return (
            !node ||
            excluded.nodes.has(node.id) ||
            superseded.has(node.id) ||
            ['rejected', 'superseded'].includes(node.context_state) ||
            excluded.blocks.has(blockFor(s, turn.id).id) ||
            excluded.blocks.has(blockFor(s, turn.parent_turn_id).id) ||
            pkg.items.some(
              (i) =>
                excluded.nodes.has(i.node_id) ||
                excluded.blocks.has(i.source_block_id) ||
                (superseded.has(i.node_id) && i.state !== 'superseded') ||
                s.nodes.find((n) => n.id === i.node_id)?.context_state !==
                  initial.nodes.find((n) => n.id === i.node_id)?.context_state,
            )
          );
        })
      )
        throw new DomainError('changed_context_policy', '模型或上下文已變更，已停止後續步驟。');
      return s;
    };
    const requireSources = (job: Job, ids: string[]) => {
      if (ids.some((id) => !job.pkg.items.some((item) => item.source_block_id === id)))
        throw new DomainError('context_blocked', '缺少必要的來源，請檢查排除項目與上下文預算。');
    };

    try {
      emit({ type: 'planning', turn_id: plan.turn.id });
      const answer = await generate(plan);
      const ideas = directions(answer, input.count);
      store.finishAnswer(plan.turn.id, answer);
      const snapshot = checkSources();
      const question = blockFor(snapshot, plan.turn.parent_turn_id);
      const planBlock = blockFor(snapshot, plan.turn.id);
      sourceIds.add(question.id);
      sourceIds.add(planBlock.id);
      const branches = store.transaction(() => {
        const forks = store.createForks({
          conversation_id: input.conversation_id,
          branches: ideas.map(({ prompt }) => ({ request_id: id(), mode: 'fork', prompt })),
        });
        return forks.map(({ node, conversation }, index) => {
          const idea = ideas[index];
          store.saveNode({ ...store.renameNode(node.id, idea.title), created_by: 'ai' });
          const job = begin(
            `branch-${index}`,
            conversation.id,
            `Answer this branch question in its language, in one or two concise paragraphs. State concrete findings and any uncertainty relevant to the original question. Do not propose more branches.\n\n${idea.prompt}`,
            idea.prompt,
          );
          requireSources(job, [question.id, planBlock.id]);
          return { job, info: { node_id: node.id, conversation_id: conversation.id, ...idea } };
        });
      });
      branches.forEach(({ job }) => track(job));
      emit({ type: 'branches', branches: branches.map(({ info }) => info) });
      const results = await Promise.all(
        branches.map(async ({ job, info }) => {
          const event = { type: 'branch' as const, node_id: info.node_id, turn_id: job.turn.id };
          emit({ ...event, status: 'running' });
          try {
            const answer = await generate(job);
            store.finishAnswer(job.turn.id, answer);
            emit({ ...event, status: 'complete' });
            return true;
          } catch (error) {
            const { message } = failure(error);
            store.failAnswer(job.turn.id, message);
            emit({ ...event, status: 'error', message });
            return false;
          }
        }),
      );
      if (!results.every(Boolean))
        throw new DomainError('branch_failed', '部分分支未完成，已保留其他結果，未進行匯流。');
      const complete = checkSources();
      const blocks = branches.map(({ job }) => blockFor(complete, job.turn.id));
      for (const block of blocks) sourceIds.add(block.id);
      const { job, node_id } = store.transaction(() => {
        const { node, conversation } = store.mergeSources({
          request_id: id(),
          title: '綜合回答',
          sources: blocks.map((block) => ({
            source_block_id: block.id,
            source_content_hash: block.content_hash,
            selector: {
              type: 'text_range',
              start_char: 0,
              end_char: block.text_content.length,
              exact: block.text_content,
            },
          })),
        });
        store.saveNode({ ...node, created_by: 'ai' });
        const merged = store.snapshot();
        const anchor = merged.excerpts.find((e) => e.id === conversation.branch_origin_excerpt_id)!;
        for (const excerptId of anchor.collection_source_ids ?? []) {
          const source = merged.excerpts.find((e) => e.id === excerptId)!;
          const card = merged.nodes.find(
            (n) => n.ref_type === 'excerpt' && n.ref_id === excerptId,
          )!;
          store.saveExcerpt({ ...source, created_by: 'ai' });
          store.saveNode({ ...card, created_by: 'ai' });
        }
        const job = begin(
          'synthesis',
          conversation.id,
          synthesisPrompt(question.id),
          synthesisQuestion,
        );
        requireSources(job, [question.id, ...blocks.map((b) => b.id)]);
        return { job, node_id: node.id };
      });
      track(job);
      const event = { node_id, conversation_id: job.turn.conversation_id, turn_id: job.turn.id };
      emit({ type: 'synthesis', ...event });
      const final = await generate(job);
      store.finishAnswer(job.turn.id, final);
      emit({ type: 'complete', ...event });
    } catch (error) {
      const { code, message } = failure(error);
      for (const job of jobs) store.failAnswer(job.turn.id, message);
      emit({ type: 'error', code, message });
    } finally {
      for (const job of jobs) liveAnswers.delete(key(job));
      request.raw.off('aborted', disconnected);
      reply.raw.off('close', disconnected);
      reply.raw.end();
    }
  });
}
