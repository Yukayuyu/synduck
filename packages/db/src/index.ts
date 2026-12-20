import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  WorkspaceSchema,
  ConversationSchema,
  TurnSchema,
  ContentBlockSchema,
  ExcerptSchema,
  EditExcerptMemoSchema,
  excerptMemo,
  ExcerptMemoMetadataSchema,
  NodeSchema,
  EdgeSchema,
  ContextSetSchema,
  ContextPackageSchema,
  AnswerSchema,
  CreateExcerptSchema,
  CreateForksSchema,
  CreateMergeSchema,
  ExternalOriginSchema,
  CreateReferenceSchema,
  ConversationSummarySchema,
  conversationSummaries,
  UNTITLED_CONVERSATION,
  CreateNoteSchema,
  EditNoteSchema,
  NoteMetadataSchema,
  noteBlock,
  noteMetadata,
  CreateLinkSchema,
  UpdateLinkSchema,
  AcceptIdeasSchema,
  type NoteMetadata,
  sourceNodeForTurn,
  DomainError,
  type Workspace,
  type Conversation,
  type Turn,
  type ContentBlock,
  type Excerpt,
  type CanvasNode,
  type Edge,
  type ContextSet,
  type ContextPackage,
  type Answer,
  type AppSnapshot,
} from '@acc/domain';
import { cardSize, planColumn, vacantPosition, visibleCards } from './flow-layout';

export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const contentHash = (text: string) =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

const migration = `
CREATE TABLE workspaces(id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)));
CREATE TABLE conversations(id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), payload TEXT NOT NULL CHECK(json_valid(payload)));
CREATE TABLE context_sets(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), payload TEXT NOT NULL CHECK(json_valid(payload)));
CREATE TABLE turns(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), parent_turn_id TEXT REFERENCES turns(id), input_context_set_id TEXT REFERENCES context_sets(id), sequence INTEGER NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(conversation_id, sequence));
CREATE UNIQUE INDEX one_generation_per_conversation ON turns(conversation_id) WHERE status = 'streaming';
CREATE TABLE content_blocks(id TEXT PRIMARY KEY, turn_id TEXT REFERENCES turns(id), payload TEXT NOT NULL CHECK(json_valid(payload)));
CREATE TABLE excerpts(id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), source_block_id TEXT NOT NULL REFERENCES content_blocks(id), payload TEXT NOT NULL CHECK(json_valid(payload)));
CREATE TABLE nodes(id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), conversation_id TEXT REFERENCES conversations(id), turn_id TEXT REFERENCES turns(id), excerpt_id TEXT REFERENCES excerpts(id), payload TEXT NOT NULL CHECK(json_valid(payload)), CHECK((conversation_id IS NOT NULL) + (turn_id IS NOT NULL) + (excerpt_id IS NOT NULL) = 1));
CREATE TABLE edges(id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), source_node_id TEXT NOT NULL REFERENCES nodes(id), target_node_id TEXT NOT NULL REFERENCES nodes(id), payload TEXT NOT NULL CHECK(json_valid(payload)));
CREATE TABLE context_packages(id TEXT PRIMARY KEY, context_set_id TEXT NOT NULL UNIQUE REFERENCES context_sets(id), payload TEXT NOT NULL CHECK(json_valid(payload)));
CREATE INDEX conversations_workspace ON conversations(workspace_id);
CREATE INDEX turns_conversation ON turns(conversation_id, sequence);
CREATE INDEX blocks_turn ON content_blocks(turn_id);
CREATE INDEX nodes_workspace ON nodes(workspace_id);
CREATE INDEX edges_source ON edges(source_node_id);
CREATE INDEX edges_target ON edges(target_node_id);
`;

export class Store {
  readonly db: DatabaseSync;
  private inTransaction = false;
  constructor(readonly path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(
        'PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;',
      );
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);',
      );
      if (!this.db.prepare('SELECT version FROM schema_migrations WHERE version = 1').get()) {
        this.transaction(() => {
          this.db.exec(migration);
          this.db.prepare('INSERT INTO schema_migrations VALUES(1, ?)').run(now());
        });
      }
      if (!this.db.prepare('SELECT version FROM schema_migrations WHERE version = 2').get()) {
        this.transaction(() => {
          this.db.exec(
            'CREATE TABLE recovery_snapshots(id TEXT PRIMARY KEY, created_at TEXT NOT NULL, name TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)));',
          );
          this.db.prepare('INSERT INTO schema_migrations VALUES(2, ?)').run(now());
        });
      }
      if (!this.db.prepare('SELECT version FROM schema_migrations WHERE version = 3').get()) {
        this.transaction(() => {
          this.db
            .exec(`CREATE TABLE canvas_catalog(id TEXT PRIMARY KEY, is_primary INTEGER NOT NULL CHECK(is_primary IN (0,1)), created_at TEXT NOT NULL, name TEXT NOT NULL);
          CREATE UNIQUE INDEX one_primary_canvas ON canvas_catalog(is_primary) WHERE is_primary = 1;
          CREATE TABLE canvas_task_owners(task_id TEXT PRIMARY KEY, canvas_id TEXT NOT NULL REFERENCES canvas_catalog(id));`);
          this.db.prepare('INSERT INTO schema_migrations VALUES(3, ?)').run(now());
        });
      }
      if (this.all('workspaces', WorkspaceSchema).length === 0) {
        const at = now();
        this.saveWorkspace({
          id: id(),
          name: '我的思考空间',
          description: null,
          root_node_id: null,
          schema_version: '0.1.0',
          revision: 0,
          settings: {
            pinned_node_ids: [],
            excluded_node_ids: [],
            viewport: { x: 0, y: 0, zoom: 1 },
          },
          created_at: at,
          updated_at: at,
        });
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close() {
    this.db.close();
  }
  transaction<T>(fn: () => T): T {
    if (this.inTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }
  private all<T>(table: string, schema: z.ZodType<T>): T[] {
    return this.db
      .prepare(`SELECT payload FROM ${table} ORDER BY rowid`)
      .all()
      .map((row) => schema.parse(JSON.parse(row.payload as string)));
  }
  private put(
    table: string,
    entity: { id: string },
    columns: Record<string, string | number | null> = {},
  ) {
    const values = { id: entity.id, ...columns, payload: JSON.stringify(entity) };
    const keys = Object.keys(values);
    this.db
      .prepare(
        `INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${keys
          .filter((k) => k !== 'id')
          .map((k) => `${k}=excluded.${k}`)
          .join(',')}`,
      )
      .run(...Object.values(values));
  }
  workspace() {
    return this.all('workspaces', WorkspaceSchema)[0];
  }
  snapshot(): AppSnapshot {
    return {
      workspace: this.workspace(),
      conversations: this.all('conversations', ConversationSchema),
      turns: this.all('turns', TurnSchema),
      blocks: this.all('content_blocks', ContentBlockSchema),
      excerpts: this.all('excerpts', ExcerptSchema),
      nodes: this.all('nodes', NodeSchema),
      edges: this.all('edges', EdgeSchema),
      context_sets: this.all('context_sets', ContextSetSchema),
      packages: this.all('context_packages', ContextPackageSchema),
    };
  }
  bump() {
    const w = this.workspace();
    this.saveWorkspace({ ...w, revision: w.revision + 1, updated_at: now() });
  }
  saveWorkspace(value: Workspace) {
    this.put('workspaces', WorkspaceSchema.parse(value));
  }
  saveConversation(value: Conversation) {
    const v = ConversationSchema.parse(value);
    this.put('conversations', v, { workspace_id: v.workspace_id });
  }
  saveTurn(value: Turn) {
    const v = TurnSchema.parse(value);
    this.put('turns', v, {
      conversation_id: v.conversation_id,
      parent_turn_id: v.parent_turn_id,
      input_context_set_id: v.input_context_set_id,
      sequence: v.sequence,
      status: v.status,
    });
  }
  saveBlock(value: ContentBlock) {
    const v = ContentBlockSchema.parse(value);
    const previous = this.db.prepare('SELECT payload FROM content_blocks WHERE id = ?').get(v.id);
    if (previous) {
      const stored = ContentBlockSchema.parse(JSON.parse(previous.payload as string));
      if (stored.structured_data?.reference && JSON.stringify(stored) !== JSON.stringify(v))
        throw new DomainError('immutable_reference', '參考原文不可覆寫；請匯入為新的參考。', 409);
    }
    this.put('content_blocks', v, { turn_id: v.turn_id });
  }
  createReference(input: z.input<typeof CreateReferenceSchema>) {
    const request = CreateReferenceSchema.parse(input);
    if (
      !request.text.trim() ||
      Buffer.byteLength(request.text) > 1024 * 1024 ||
      request.text.includes('\0')
    )
      throw new DomainError('reference_text_invalid', '參考文字須為非空文字，且不超過 1 MiB。');
    return this.transaction(() => {
      const state = this.snapshot();
      const prior = state.blocks.find(
        (b) => b.structured_data?.reference_request_id === request.request_id,
      );
      if (prior) {
        if (
          prior.text_content !== request.text ||
          JSON.stringify(prior.structured_data?.reference) !== JSON.stringify(request.metadata)
        )
          throw new DomainError(
            'reference_request_reused',
            '匯入請求已用於不同內容，請重新匯入。',
            409,
          );
        return {
          node: state.nodes.find((n) => n.ref_type === 'turn' && n.ref_id === prior.turn_id)!,
          block: prior,
        };
      }
      const at = now(),
        conversationId = id(),
        turnId = id();
      this.saveConversation({
        id: conversationId,
        workspace_id: state.workspace.id,
        title: request.title,
        status: 'active',
        root_turn_id: turnId,
        summary_block_id: null,
        branch_origin_excerpt_id: null,
        created_at: at,
        updated_at: at,
      });
      this.saveTurn({
        id: turnId,
        conversation_id: conversationId,
        parent_turn_id: null,
        actor: 'tool',
        sequence: 1,
        model_provider: null,
        model_id: null,
        input_context_set_id: null,
        status: 'complete',
        created_at: at,
        used_source_ids: [],
        suggested_graph_updates: [],
        error: null,
      });
      const block: ContentBlock = {
        id: id(),
        turn_id: turnId,
        block_type: request.metadata.format === 'markdown' ? 'markdown' : 'text',
        ordinal: 0,
        mime_type: 'text/plain',
        text_content: request.text,
        asset_id: null,
        structured_data: { reference: request.metadata, reference_request_id: request.request_id },
        content_hash: contentHash(request.text),
        created_at: at,
        updated_at: at,
      };
      this.saveBlock(block);
      const node = this.createNode(
        'turn',
        turnId,
        request.title,
        request.position?.x ?? 100,
        request.position?.y ?? 100,
        { width: 420, height: 520 },
      );
      node.context_state = 'reference';
      node.representation.summary = request.text.slice(0, 240);
      this.saveNode(node);
      if (!state.workspace.root_node_id)
        this.saveWorkspace({ ...this.workspace(), root_node_id: node.id });
      this.bump();
      return { node, block };
    });
  }
  saveExcerpt(value: Excerpt) {
    const v = ExcerptSchema.parse(value);
    this.put('excerpts', v, { workspace_id: v.workspace_id, source_block_id: v.source_block_id });
  }
  saveNode(value: CanvasNode) {
    const v = NodeSchema.parse(value);
    this.put('nodes', v, {
      workspace_id: v.workspace_id,
      conversation_id: v.ref_type === 'conversation' ? v.ref_id : null,
      turn_id: v.ref_type === 'turn' ? v.ref_id : null,
      excerpt_id: v.ref_type === 'excerpt' ? v.ref_id : null,
    });
  }
  setNodeDeleted(nodeId: string, deleted: boolean) {
    return this.transaction(() => {
      const snapshot = this.snapshot();
      const node = snapshot.nodes.find((n) => n.id === nodeId);
      if (!node) throw new DomainError('missing_node', '找不到卡片。', 404);
      if (
        snapshot.turns.some(
          (turn) =>
            turn.status === 'streaming' &&
            ((node.ref_type === 'conversation' && turn.conversation_id === node.ref_id) ||
              (node.ref_type === 'turn' && turn.id === node.ref_id)),
        )
      )
        throw new DomainError(
          'generation_active',
          '請等這段對話的回答完成後再刪除或還原卡片。',
          409,
        );
      if ((node.visibility === 'hidden') === deleted) return node;
      const members = snapshot.excerpts.find((e) => e.id === node.ref_id)?.collection_source_ids;
      const position = deleted
        ? { x: node.x, y: node.y }
        : vacantPosition(
            visibleCards(snapshot).filter((n) => !members?.includes(n.ref_id)),
            node,
          );
      const updated = {
        ...node,
        ...position,
        visibility: deleted ? ('hidden' as const) : ('normal' as const),
        updated_at: now(),
      };
      this.saveNode(updated);
      if (deleted && members) this.placeRevealedExcerpts(members);
      this.bump();
      return updated;
    });
  }
  renameNode(nodeId: string, title: string) {
    return this.transaction(() => {
      const snapshot = this.snapshot();
      const node = snapshot.nodes.find((n) => n.id === nodeId);
      if (!node) throw new DomainError('missing_node', '找不到卡片。', 404);
      if (node.visibility === 'hidden')
        throw new DomainError('deleted_node', '請先從回收桶還原卡片。', 409);
      if (
        snapshot.turns.some(
          (turn) =>
            turn.status === 'streaming' &&
            ((node.ref_type === 'conversation' && turn.conversation_id === node.ref_id) ||
              (node.ref_type === 'turn' && turn.id === node.ref_id)),
        )
      )
        throw new DomainError('generation_active', '請等這段對話的回答完成後再重新命名。', 409);
      const updated = NodeSchema.parse({
        ...node,
        title: title.trim(),
        representation: { ...node.representation, overview: title.trim() },
        updated_at: now(),
      });
      if (updated.title === node.title) return node;
      if (node.ref_type === 'conversation') {
        const conversation = snapshot.conversations.find((c) => c.id === node.ref_id)!;
        this.saveConversation({
          ...conversation,
          title: updated.title,
          updated_at: updated.updated_at,
        });
      } else if (node.ref_type === 'excerpt') {
        const excerpt = snapshot.excerpts.find((e) => e.id === node.ref_id)!;
        this.saveExcerpt({ ...excerpt, title: updated.title });
      }
      this.saveNode(updated);
      this.bump();
      return updated;
    });
  }
  saveEdge(value: Edge) {
    const v = EdgeSchema.parse(value);
    this.put('edges', v, {
      workspace_id: v.workspace_id,
      source_node_id: v.source_node_id,
      target_node_id: v.target_node_id,
    });
  }
  saveContext(value: ContextSet, pkg: ContextPackage) {
    this.transaction(() => {
      const v = ContextSetSchema.parse(value);
      const p = ContextPackageSchema.parse(pkg);
      if (v.id !== p.context_set_id)
        throw new DomainError('context_mismatch', 'Context package does not match its set');
      const existing = this.db.prepare('SELECT payload FROM context_sets WHERE id = ?').get(v.id);
      const stored = this.db
        .prepare('SELECT payload FROM context_packages WHERE context_set_id = ?')
        .get(v.id);
      if (existing) {
        const before = ContextSetSchema.parse(JSON.parse(existing.payload as string));
        const transition = { ...before, status: v.status, target_turn_id: v.target_turn_id };
        if (
          JSON.stringify(transition) !== JSON.stringify(v) ||
          (before.status === 'used' &&
            (v.status !== 'used' || before.target_turn_id !== v.target_turn_id))
        )
          throw new DomainError('immutable_context', '已保存的上下文快照不可修改。', 409);
      }
      if (
        stored &&
        JSON.stringify(ContextPackageSchema.parse(JSON.parse(stored.payload as string))) !==
          JSON.stringify(p)
      )
        throw new DomainError('immutable_context', '已保存的输入包不可修改。', 409);
      this.put('context_sets', v, { conversation_id: v.conversation_id });
      this.put('context_packages', { ...p, id: p.package_id }, { context_set_id: v.id });
    });
  }
  private placeRevealedExcerpts(ids: string[]) {
    // A collection member's old location may have been reused while it was grouped.
    const revealed = new Set(ids);
    const cards = visibleCards(this.snapshot());
    const occupied = cards.filter((n) => !revealed.has(n.ref_id));
    for (const card of cards) {
      if (!revealed.has(card.ref_id)) continue;
      const position = vacantPosition(occupied, card);
      const placed = { ...card, ...position };
      if (placed.y !== card.y) this.saveNode({ ...placed, updated_at: now() });
      occupied.push(placed);
    }
  }
  private createNode(
    type: CanvasNode['type'],
    refId: string,
    title: string,
    x: number,
    y: number,
    dimensions?: { width: number; height: number },
  ) {
    const { width, height } =
      dimensions ?? (type === 'conversation' ? cardSize.conversation : cardSize.excerpt);
    ({ x, y } = vacantPosition(visibleCards(this.snapshot()), { type, x, y, width, height }));
    const at = now();
    const n: CanvasNode = {
      id: id(),
      workspace_id: this.workspace().id,
      type,
      ref_type: type,
      ref_id: refId,
      title,
      x,
      y,
      width,
      height,
      z_index: 0,
      collapsed: false,
      visibility: 'normal',
      context_state: 'active',
      representation: { overview: title, summary: '' },
      created_by: 'human',
      created_at: at,
      updated_at: at,
    };
    this.saveNode(n);
    return n;
  }
  private structural(
    source: string,
    target: string,
    type: 'excerpt_from' | 'branch_from' | 'continue_from' | 'generated_from',
  ) {
    const at = now();
    this.saveEdge({
      id: id(),
      workspace_id: this.workspace().id,
      source_node_id: source,
      target_node_id: target,
      edge_class: 'structural',
      type,
      direction: 'directed',
      provenance: 'system',
      confidence: null,
      confirmed: true,
      label: null,
      metadata: {},
      created_at: at,
      updated_at: at,
    });
  }
  createConversation(title: string, origin?: Excerpt, position?: { x: number; y: number }) {
    return this.transaction(() => {
      const w = this.workspace();
      const count = this.snapshot().conversations.length;
      const at = now();
      const c: Conversation = {
        id: id(),
        workspace_id: w.id,
        title,
        status: 'active',
        root_turn_id: null,
        summary_block_id: null,
        branch_origin_excerpt_id: origin?.id ?? null,
        created_at: at,
        updated_at: at,
      };
      this.saveConversation(c);
      const node = this.createNode(
        'conversation',
        c.id,
        title,
        position?.x ?? 100 + (count % 3) * 460,
        position?.y ?? 100 + Math.floor(count / 3) * 740,
      );
      if (!w.root_node_id) this.saveWorkspace({ ...w, root_node_id: node.id });
      this.bump();
      return { conversation: c, node };
    });
  }
  createExcerpt(input: z.input<typeof CreateExcerptSchema>, position?: { x: number; y: number }) {
    const request = CreateExcerptSchema.parse(input);
    return this.transaction(() => {
      const s = this.snapshot();
      const block = s.blocks.find((b) => b.id === request.source_block_id);
      if (!block || block.text_content === null)
        throw new DomainError('missing_source', '找不到摘录来源', 404);
      const sel = request.selector;
      if (
        contentHash(block.text_content) !== request.source_content_hash ||
        block.content_hash !== request.source_content_hash ||
        block.text_content.slice(sel.start_char, sel.end_char) !== sel.exact ||
        sel.end_char > block.text_content.length
      )
        throw new DomainError('stale_source', '来源已变化，请重新选择文字', 409);
      const turn = s.turns.find((t) => t.id === block.turn_id);
      const sourceNode = sourceNodeForTurn(s.nodes, turn, s.turns);
      if (!sourceNode) throw new DomainError('missing_source', '来源对话不存在', 404);
      if (sourceNode.visibility === 'hidden')
        throw new DomainError('deleted_node', '請先還原來源卡片，再建立摘錄。', 409);
      const excerpt: Excerpt = {
        id: id(),
        workspace_id: s.workspace.id,
        source_block_id: block.id,
        selector: sel,
        snapshot_text: sel.exact,
        source_content_hash: block.content_hash,
        title: sel.exact.slice(0, 60),
        created_by: 'human',
        created_at: now(),
      };
      if (block.structured_data?.external_origin) {
        const original = ExternalOriginSchema.parse(block.structured_data.external_origin);
        excerpt.external_origin = {
          ...original,
          selector: {
            ...sel,
            start_char: original.selector.start_char + sel.start_char,
            end_char: original.selector.start_char + sel.end_char,
          },
        };
      }
      this.saveExcerpt(excerpt);
      const { x, y } = position ?? planColumn(s, [sourceNode], 'excerpt')[0];
      const node = this.createNode('excerpt', excerpt.id, excerpt.title, x, y);
      this.structural(sourceNode.id, node.id, 'excerpt_from');
      const branch = request.branch ? this.branchExcerpt(excerpt.id) : null;
      this.bump();
      return { excerpt, node, branch };
    });
  }
  saveExcerptMemo(excerptId: string, input: z.input<typeof EditExcerptMemoSchema>) {
    const request = EditExcerptMemoSchema.parse(input);
    return this.transaction(() => {
      const state = this.snapshot();
      const excerpt = state.excerpts.find((e) => e.id === excerptId);
      const node = state.nodes.find((n) => n.ref_type === 'excerpt' && n.ref_id === excerptId);
      if (!excerpt || !node || node.visibility === 'hidden')
        throw new DomainError('missing_excerpt', '找不到可編輯的摘錄。', 404);
      const current = excerptMemo(state, excerpt);
      if (excerpt.memo_block_id && !current)
        throw new DomainError('missing_memo', '備註記錄不完整。', 409);
      if ((current?.text_content ?? '') === request.text)
        return { excerpt, block: current ?? null };
      if ((excerpt.memo_block_id ?? null) !== request.expected_block_id)
        throw new DomainError('memo_changed', '備註已在其他地方更新，請重新開啟後再修改。', 409);
      let conversationId =
        current && state.turns.find((t) => t.id === current.turn_id)?.conversation_id;
      if (!conversationId) {
        if (excerpt.memo_block_id) throw new DomainError('missing_memo', '備註記錄不完整。', 409);
        conversationId = id();
        const at = now();
        this.saveConversation({
          id: conversationId,
          workspace_id: state.workspace.id,
          title: '摘錄備註',
          status: 'active',
          root_turn_id: null,
          summary_block_id: null,
          branch_origin_excerpt_id: null,
          created_at: at,
          updated_at: at,
        });
      }
      const turn = this.appendTurn(conversationId, 'human', null);
      this.saveTurn({ ...turn, status: 'complete' });
      const block: ContentBlock = {
        id: id(),
        turn_id: turn.id,
        block_type: 'markdown',
        ordinal: 0,
        mime_type: 'text/markdown',
        text_content: request.text,
        asset_id: null,
        structured_data: {
          excerpt_memo: ExcerptMemoMetadataSchema.parse({
            excerpt_id: excerptId,
            version:
              (ExcerptMemoMetadataSchema.safeParse(current?.structured_data?.excerpt_memo).data
                ?.version ?? 0) + 1,
          }),
        },
        content_hash: contentHash(request.text),
        created_at: now(),
        updated_at: now(),
      };
      this.saveBlock(block);
      const updated = { ...excerpt, memo_block_id: block.id };
      this.saveExcerpt(updated);
      this.bump();
      return { excerpt: updated, block };
    });
  }
  branchExcerpt(excerptId: string) {
    return this.transaction(() => {
      const s = this.snapshot();
      const excerpt = s.excerpts.find((e) => e.id === excerptId);
      const node = s.nodes.find((n) => n.ref_type === 'excerpt' && n.ref_id === excerptId);
      if (!excerpt || !node) throw new DomainError('missing_excerpt', '找不到摘录', 404);
      if (node.visibility === 'hidden')
        throw new DomainError('deleted_node', '請先還原摘錄卡片，再建立分支。', 409);
      const result = this.createConversation(
        `分支 · ${excerpt.title.slice(0, 45)}`,
        excerpt,
        planColumn(s, [node], 'conversation')[0],
      );
      this.structural(node.id, result.node.id, 'branch_from');
      return result;
    });
  }
  mergeSources(input: z.input<typeof CreateMergeSchema>) {
    const request = CreateMergeSchema.parse(input);
    return this.transaction(() => {
      const snapshot = this.snapshot();
      const fingerprint = contentHash(
        JSON.stringify({ title: request.title, sources: request.sources }),
      );
      const previous = snapshot.edges.find(
        (edge) => edge.metadata.merge_request_id === request.request_id,
      );
      if (previous) {
        if (previous.metadata.merge_fingerprint !== fingerprint)
          throw new DomainError('request_conflict', '這次匯流請求已用於其他來源。', 409);
        const node = snapshot.nodes.find((n) => n.id === previous.target_node_id)!;
        const conversation = snapshot.conversations.find((c) => c.id === node.ref_id)!;
        if (node.visibility === 'hidden')
          throw new DomainError('deleted_node', '請先還原匯流對話。', 409);
        return { node, conversation };
      }
      if (
        new Set(request.sources.map((source) => source.source_block_id)).size !==
        request.sources.length
      )
        throw new DomainError('duplicate_source', '請選擇不同的來源。');
      const origins = request.sources.map((source) => {
        const block = snapshot.blocks.find((b) => b.id === source.source_block_id);
        const turn = snapshot.turns.find((t) => t.id === block?.turn_id);
        if (turn && turn.status !== 'complete')
          throw new DomainError('source_incomplete', '請等來源內容完成，再建立匯流。', 409);
        const node = sourceNodeForTurn(snapshot.nodes, turn, snapshot.turns);
        if (!node) throw new DomainError('missing_source', '来源对话不存在', 404);
        return node;
      });
      const first = this.createExcerpt(
        { ...request.sources[0], branch: false },
        planColumn(snapshot, origins, 'excerpt')[0],
      );
      for (const source of request.sources.slice(1))
        this.addToCollection(first.excerpt.id, { ...source, branch: false });
      const result = this.branchExcerpt(first.excerpt.id);
      this.renameNode(first.node.id, `匯流 · ${request.title}`.slice(0, 160));
      this.renameNode(result.node.id, request.title);
      const edge = this.snapshot().edges.find(
        (e) => e.target_node_id === result.node.id && e.type === 'branch_from',
      )!;
      this.saveEdge({
        ...edge,
        metadata: {
          ...edge.metadata,
          merge_request_id: request.request_id,
          merge_fingerprint: fingerprint,
        },
      });
      return {
        node: this.snapshot().nodes.find((n) => n.id === result.node.id)!,
        conversation: this.snapshot().conversations.find((c) => c.id === result.conversation.id)!,
      };
    });
  }
  createForks(input: z.infer<typeof CreateForksSchema>) {
    const request = CreateForksSchema.parse(input);
    return this.transaction(() => {
      const s = this.snapshot();
      const parent = s.conversations.find((c) => c.id === request.conversation_id);
      const parentNode = s.nodes.find(
        (n) => n.ref_type === 'conversation' && n.ref_id === parent?.id,
      );
      if (!parent || !parentNode || parentNode.visibility === 'hidden')
        throw new DomainError('missing_conversation', '找不到可分叉的对话', 404);
      if (new Set(request.branches.map((b) => b.request_id)).size !== request.branches.length)
        throw new DomainError('duplicate_request', '分支请求不能重复');
      const turns = s.turns
        .filter((t) => t.conversation_id === parent.id && t.status === 'complete')
        .sort((a, b) => a.sequence - b.sequence);
      const turnIds = new Set(turns.map((t) => t.id));
      const origin = s.excerpts.find((e) => e.id === parent.branch_origin_excerpt_id);
      const sourceBlocks = [
        ...new Set([
          ...(parent.fork_origin?.source_block_ids ?? []),
          ...s.blocks.filter((b) => b.turn_id && turnIds.has(b.turn_id)).map((b) => b.id),
        ]),
      ];
      const sourceExcerpts = [
        ...new Set([
          ...(parent.fork_origin?.source_excerpt_ids ?? []),
          ...(origin ? (origin.collection_source_ids ?? [origin.id]) : []),
        ]),
      ];
      if (sourceBlocks.length > 2000 || sourceExcerpts.length > 200)
        throw new DomainError('fork_too_large', '背景过多，请先摘录需要的部分再分支。');
      const branches = request.branches.map((entry) => ({
        entry,
        existing: s.conversations.find((c) => c.fork_origin?.request_id === entry.request_id),
      }));
      const pending = branches.filter(({ existing }) => !existing).length;
      const positions = pending ? planColumn(s, [parentNode], 'conversation', pending) : [];
      let index = 0;
      return branches.map(({ entry, existing }) => {
        if (existing) {
          if (
            existing.fork_origin?.conversation_id !== parent.id ||
            existing.fork_origin.initial_prompt !== entry.prompt ||
            existing.fork_origin.mode !== entry.mode
          )
            throw new DomainError('request_conflict', '此分支请求已用于其他内容。', 409);
          const node = s.nodes.find(
            (n) => n.ref_type === 'conversation' && n.ref_id === existing.id,
          );
          if (!node || node.visibility === 'hidden')
            throw new DomainError('deleted_node', '分支已删除，请先还原。', 409);
          return { conversation: existing, node };
        }
        const created = this.createConversation(
          entry.prompt.slice(0, 48),
          undefined,
          positions[index++],
        );
        const conversation: Conversation = {
          ...created.conversation,
          fork_origin: {
            conversation_id: parent.id,
            turn_id: turns.at(-1)?.id ?? null,
            mode: entry.mode,
            request_id: entry.request_id,
            initial_prompt: entry.prompt,
            source_block_ids: sourceBlocks,
            source_excerpt_ids: sourceExcerpts,
          },
        };
        this.saveConversation(conversation);
        this.structural(parentNode.id, created.node.id, 'continue_from');
        return { ...created, conversation };
      });
    });
  }
  addToCollection(excerptId: string, input: z.input<typeof CreateExcerptSchema>) {
    return this.transaction(() => {
      const s = this.snapshot();
      const anchor = s.excerpts.find((e) => e.id === excerptId);
      const node = s.nodes.find((n) => n.ref_type === 'excerpt' && n.ref_id === excerptId);
      if (!anchor || !node || node.visibility === 'hidden')
        throw new DomainError('missing_excerpt', '找不到汇合点', 404);
      if (
        s.excerpts.some((e) => e.id !== anchor.id && e.collection_source_ids?.includes(anchor.id))
      )
        throw new DomainError('nested_collection', '请加入已有的汇合点。');
      const request = CreateExcerptSchema.parse({ ...input, branch: false });
      const ids = anchor.collection_source_ids ?? [anchor.id];
      const duplicate = s.excerpts.find(
        (e) =>
          ids.includes(e.id) &&
          e.source_block_id === request.source_block_id &&
          e.source_content_hash === request.source_content_hash &&
          e.selector.start_char === request.selector.start_char &&
          e.selector.end_char === request.selector.end_char,
      );
      // Validate source hashes even on an idempotent duplicate add.
      const block = s.blocks.find((b) => b.id === request.source_block_id);
      if (
        !block ||
        contentHash(block.text_content ?? '') !== request.source_content_hash ||
        block.text_content?.slice(request.selector.start_char, request.selector.end_char) !==
          request.selector.exact
      )
        throw new DomainError('stale_source', '来源已变化，请重新选择文字', 409);
      if (duplicate) return { excerpt: anchor, node };
      if (ids.length >= 200)
        throw new DomainError('collection_full', '汇合点最多保留 200 处摘录。');
      const source = this.createExcerpt(request);
      const excerpt: Excerpt = { ...anchor, collection_source_ids: [...ids, source.excerpt.id] };
      this.saveExcerpt(excerpt);
      this.bump();
      return { excerpt, node };
    });
  }
  removeCollectionSource(excerptId: string, sourceId: string) {
    return this.transaction(() => {
      const s = this.snapshot();
      const anchor = s.excerpts.find((e) => e.id === excerptId);
      const node = s.nodes.find((n) => n.ref_type === 'excerpt' && n.ref_id === excerptId);
      if (!anchor || !node || node.visibility === 'hidden')
        throw new DomainError('missing_excerpt', '找不到汇合点', 404);
      const ids = anchor.collection_source_ids ?? [anchor.id];
      if (!ids.includes(sourceId))
        throw new DomainError('missing_source', '摘录不在此汇合点中。', 404);
      if (ids.length === 1)
        throw new DomainError('empty_collection', '请至少保留一处摘录，或删除整个汇合点。');
      const excerpt = { ...anchor, collection_source_ids: ids.filter((id) => id !== sourceId) };
      this.saveExcerpt(excerpt);
      if (sourceId !== anchor.id) this.placeRevealedExcerpts([sourceId]);
      this.bump();
      return { excerpt, node };
    });
  }
  appendTurn(
    conversationId: string,
    actor: 'human' | 'assistant' | 'system',
    text: string | null,
    options?: { context: string; provider: string; model: string },
  ) {
    const s = this.snapshot();
    const c = s.conversations.find((c) => c.id === conversationId);
    if (!c) throw new DomainError('missing_conversation', '找不到对话', 404);
    const previous = s.turns
      .filter((t) => t.conversation_id === conversationId)
      .sort((a, b) => a.sequence - b.sequence)
      .at(-1);
    const turn: Turn = {
      id: id(),
      conversation_id: conversationId,
      parent_turn_id: previous?.id ?? null,
      actor,
      sequence: (previous?.sequence ?? 0) + 1,
      model_provider: options?.provider ?? null,
      model_id: options?.model ?? null,
      input_context_set_id: options?.context ?? null,
      status: text === null ? 'streaming' : 'complete',
      created_at: now(),
      used_source_ids: [],
      suggested_graph_updates: [],
      error: null,
    };
    this.saveTurn(turn);
    if (text !== null) this.addText(turn.id, text);
    this.saveConversation({ ...c, root_turn_id: c.root_turn_id ?? turn.id, updated_at: now() });
    return turn;
  }
  private addText(turnId: string, text: string) {
    const at = now();
    const b: ContentBlock = {
      id: id(),
      turn_id: turnId,
      block_type: 'text',
      ordinal: 0,
      mime_type: 'text/plain',
      text_content: text,
      content_hash: contentHash(text),
      asset_id: null,
      structured_data: null,
      created_at: at,
      updated_at: at,
    };
    this.saveBlock(b);
    return b;
  }
  beginAnswer(
    contextId: string,
    provider: string,
    model: string,
    message?: { actor: 'human' | 'system'; text: string },
  ) {
    return this.transaction(() => {
      const s = this.snapshot();
      const set = s.context_sets.find((c) => c.id === contextId);
      const pkg = s.packages.find((p) => p.context_set_id === contextId);
      if (!set || !pkg) throw new DomainError('missing_context', '请先预览上下文', 404);
      if (set.status === 'used')
        throw new DomainError('already_used', '该上下文已发送，请创建新预览', 409);
      if (set.graph_snapshot_version !== s.workspace.revision)
        throw new DomainError('stale_preview', '内容已变化，请重新预览后发送', 409);
      if (!pkg.sendable)
        throw new DomainError('context_blocked', '上下文存在阻塞问题，请先处理', 409);
      if (
        s.turns.some((t) => t.conversation_id === set.conversation_id && t.status === 'streaming')
      )
        throw new DomainError('busy', '对话正在生成回答', 409);
      const conversation = s.conversations.find((c) => c.id === set.conversation_id);
      const card = s.nodes.find(
        (n) => n.ref_type === 'conversation' && n.ref_id === set.conversation_id,
      );
      // An unnamed conversation is named after its first question.
      // Workflow instructions remain inspectable in the package. The thread
      // shows the original question and identifies generated follow-ups.
      const question = message?.text ?? set.prompt_text;
      const named = question.replace(/\s+/g, ' ').trim().slice(0, 40);
      const rename =
        conversation?.title === UNTITLED_CONVERSATION &&
        named.length > 0 &&
        !s.turns.some((t) => t.conversation_id === set.conversation_id);
      this.appendTurn(set.conversation_id, message?.actor ?? 'human', question);
      if (rename && conversation) {
        const current = this.snapshot().conversations.find((c) => c.id === conversation.id)!;
        this.saveConversation({ ...current, title: named });
        if (card && card.title === UNTITLED_CONVERSATION)
          this.saveNode({
            ...card,
            title: named,
            representation: { ...card.representation, overview: named },
            updated_at: now(),
          });
      }
      const turn = this.appendTurn(set.conversation_id, 'assistant', null, {
        context: set.id,
        provider,
        model,
      });
      this.saveContext({ ...set, status: 'used', target_turn_id: turn.id }, pkg);
      this.bump();
      return { turn, pkg };
    });
  }
  finishAnswer(turnId: string, raw: Answer) {
    const answer = AnswerSchema.parse(raw);
    return this.transaction(() => {
      const s = this.snapshot();
      const turn = s.turns.find((t) => t.id === turnId);
      if (!turn || turn.status !== 'streaming')
        throw new DomainError('invalid_turn', '回答状态已变化', 409);
      const pkg = s.packages.find((p) => p.context_set_id === turn.input_context_set_id);
      const allowed = new Set(pkg?.items.map((i) => i.source_id));
      if (
        [
          ...answer.used_source_ids,
          ...answer.suggested_graph_updates.flatMap((p) => p.source_ids),
        ].some((source) => !allowed.has(source))
      )
        throw new DomainError('invalid_sources', '模型返回了未提供的来源', 502);
      this.addText(turn.id, answer.answer);
      this.saveTurn({
        ...turn,
        status: 'complete',
        used_source_ids: answer.used_source_ids,
        suggested_graph_updates: answer.suggested_graph_updates,
      });
      const node = s.nodes.find(
        (n) => n.ref_type === 'conversation' && n.ref_id === turn.conversation_id,
      );
      if (node)
        this.saveNode({
          ...node,
          representation: { ...node.representation, summary: answer.answer.slice(0, 180) },
          updated_at: now(),
        });
      this.bump();
    });
  }
  // A summary is an ordinary assistant turn with a sealed input package. It lives in
  // a backing conversation without a card, so it never appears as a message of the
  // conversation it summarizes.
  beginSummary(set: ContextSet, pkg: ContextPackage, provider: string, model: string) {
    return this.beginBacking('summary', set, pkg, provider, model);
  }
  beginBrainstorm(set: ContextSet, pkg: ContextPackage, provider: string, model: string) {
    return this.beginBacking('brainstorm', set, pkg, provider, model);
  }
  // Summaries and brainstorms are sealed assistant turns stored in a backing
  // conversation without a card; the context set names the conversation they serve.
  private beginBacking(
    kind: 'summary' | 'brainstorm',
    set: ContextSet,
    pkg: ContextPackage,
    provider: string,
    model: string,
  ) {
    const label = kind === 'summary' ? '摘要' : '腦力激盪';
    if (!set.id.startsWith(kind + '-'))
      throw new DomainError('invalid_request', '請求類型不符。', 400);
    return this.transaction(() => {
      const s = this.snapshot();
      const target = s.conversations.find((c) => c.id === set.conversation_id);
      if (!target) throw new DomainError('missing_conversation', '找不到对话', 404);
      if (s.context_sets.some((c) => c.id === set.id))
        throw new DomainError('already_used', `這個${label}請求已處理，請勿重複提交。`, 409);
      if (!pkg.sendable)
        throw new DomainError(
          kind + '_blocked',
          pkg.diagnostics[0] ?? `目前不能進行${label}。`,
          409,
        );
      if (
        s.turns.some(
          (t) =>
            t.status === 'streaming' &&
            s.context_sets.some(
              (c) =>
                c.id === t.input_context_set_id &&
                c.conversation_id === target.id &&
                c.id.startsWith(kind + '-'),
            ),
        )
      )
        throw new DomainError('busy', `這條對話正在進行${label}。`, 409);
      const at = now();
      const backing: Conversation = {
        id: id(),
        workspace_id: target.workspace_id,
        title: `${label} · ${target.title}`.slice(0, 160),
        status: 'active',
        root_turn_id: null,
        summary_block_id: null,
        branch_origin_excerpt_id: null,
        created_at: at,
        updated_at: at,
      };
      this.saveConversation(backing);
      this.saveContext(set, pkg);
      const turn = this.appendTurn(backing.id, 'assistant', null, {
        context: set.id,
        provider,
        model,
      });
      this.saveContext({ ...set, status: 'used', target_turn_id: turn.id }, pkg);
      this.bump();
      return { turn, pkg };
    });
  }
  finishSummary(turnId: string, raw: Answer) {
    return this.transaction(() => {
      const before = this.snapshot();
      const turn = before.turns.find((t) => t.id === turnId);
      const set = before.context_sets.find((c) => c.id === turn?.input_context_set_id);
      const pkg = before.packages.find((p) => p.context_set_id === set?.id);
      if (!turn || !set || !pkg || !set.id.startsWith('summary-'))
        throw new DomainError('invalid_turn', '摘要状态已变化', 409);
      this.finishAnswer(turnId, raw);
      const block = this.snapshot().blocks.find((b) => b.turn_id === turnId)!;
      const summary = ConversationSummarySchema.parse({
        conversation_id: set.conversation_id,
        request_id: set.id.slice('summary-'.length),
        summary_version: 1,
        source_block_ids: pkg.items.map((i) => i.source_block_id),
        source_content_hashes: pkg.items.map((i) => i.content_hash),
        status: 'active',
      });
      const saved = { ...block, structured_data: { summary } };
      this.saveBlock(saved);
      const target = this.snapshot().conversations.find((c) => c.id === set.conversation_id)!;
      this.saveConversation({ ...target, summary_block_id: block.id, updated_at: now() });
      this.bump();
      return saved;
    });
  }
  discardSummary(blockId: string) {
    return this.transaction(() => {
      const s = this.snapshot();
      const block = s.blocks.find((b) => b.id === blockId);
      const parsed = ConversationSummarySchema.safeParse(block?.structured_data?.summary);
      if (!block || !parsed.success) throw new DomainError('missing_summary', '找不到摘要', 404);
      if (parsed.data.status === 'discarded') return block;
      // Text, hash and the sealed input stay; only future use is switched off.
      const saved = {
        ...block,
        structured_data: { summary: { ...parsed.data, status: 'discarded' as const } },
        updated_at: now(),
      };
      this.saveBlock(saved);
      const target = s.conversations.find((c) => c.id === parsed.data.conversation_id);
      if (target?.summary_block_id === blockId) {
        const next = conversationSummaries(this.snapshot(), target.id).find(
          (entry) => entry.summary.status === 'active',
        );
        this.saveConversation({
          ...target,
          summary_block_id: next?.block.id ?? null,
          updated_at: now(),
        });
      }
      this.bump();
      return saved;
    });
  }
  // ---- Notes -------------------------------------------------------------
  createNote(
    input: z.input<typeof CreateNoteSchema>,
    idea?: NonNullable<NoteMetadata['idea']> & { title: string },
    by: 'human' | 'ai' = 'human',
  ) {
    const request = CreateNoteSchema.parse(input);
    return this.transaction(() => {
      const state = this.snapshot();
      const prior = state.blocks.find(
        (b) => noteMetadata(b)?.request_id === request.request_id && noteMetadata(b)?.version === 1,
      );
      if (prior) {
        if (prior.text_content !== request.text)
          throw new DomainError('note_request_reused', '這個新增請求已用於不同內容。', 409);
        const card = state.nodes.find((n) => n.ref_type === 'turn' && n.ref_id === prior.turn_id);
        // A later edit moved the card to a newer turn; find it through the conversation.
        const turn = state.turns.find((t) => t.id === prior.turn_id)!;
        const current =
          card ??
          state.nodes.find(
            (n) =>
              n.ref_type === 'turn' &&
              state.turns.some(
                (t) => t.id === n.ref_id && t.conversation_id === turn.conversation_id,
              ),
          )!;
        return { node: current, block: prior };
      }
      const at = now();
      const conversationId = id();
      const title = idea?.title ?? noteTitle(request.text);
      this.saveConversation({
        id: conversationId,
        workspace_id: state.workspace.id,
        title,
        status: 'active',
        root_turn_id: null,
        summary_block_id: null,
        branch_origin_excerpt_id: null,
        created_at: at,
        updated_at: at,
      });
      const turn = this.appendTurn(conversationId, 'human', null);
      this.saveTurn({ ...turn, status: 'complete' });
      const metadata: NoteMetadata = {
        kind: idea ? 'idea' : 'note',
        color: request.color,
        request_id: request.request_id,
        version: 1,
        ...(idea
          ? {
              idea: {
                brainstorm_turn_id: idea.brainstorm_turn_id,
                index: idea.index,
                prompt: idea.prompt,
                source_node_id: idea.source_node_id,
              },
            }
          : {}),
      };
      const block = this.noteText(turn.id, request.text, metadata);
      const node = this.createNode(
        'turn',
        turn.id,
        title,
        request.position?.x ?? 100,
        request.position?.y ?? 100,
        { width: 300, height: 220 },
      );
      const saved = {
        ...node,
        created_by: by,
        representation: { overview: title, summary: request.text.slice(0, 240) },
      };
      this.saveNode(saved);
      if (!state.workspace.root_node_id)
        this.saveWorkspace({ ...this.workspace(), root_node_id: node.id });
      this.bump();
      return { node: saved, block };
    });
  }
  private noteText(turnId: string, text: string, metadata: NoteMetadata) {
    const at = now();
    const block: ContentBlock = {
      id: id(),
      turn_id: turnId,
      block_type: 'markdown',
      ordinal: 0,
      mime_type: 'text/markdown',
      text_content: text,
      asset_id: null,
      structured_data: { note: NoteMetadataSchema.parse(metadata) },
      content_hash: contentHash(text),
      created_at: at,
      updated_at: at,
    };
    this.saveBlock(block);
    return block;
  }
  // Earlier versions stay as turns, so excerpts and sealed inputs that used them stay valid.
  editNote(nodeId: string, input: z.input<typeof EditNoteSchema>) {
    const request = EditNoteSchema.parse(input);
    return this.transaction(() => {
      const state = this.snapshot();
      const node = state.nodes.find((n) => n.id === nodeId);
      const block = node && noteBlock(state, node);
      const metadata = noteMetadata(block);
      if (!node || !block || !metadata) throw new DomainError('missing_note', '找不到筆記。', 404);
      if (node.visibility === 'hidden')
        throw new DomainError('deleted_node', '請先從回收桶還原卡片。', 409);
      const color = request.color ?? metadata.color;
      if (request.text === block.text_content && color === metadata.color) return node;
      const conversationId = state.turns.find((t) => t.id === block.turn_id)!.conversation_id;
      const turn = this.appendTurn(conversationId, 'human', null);
      this.saveTurn({ ...turn, status: 'complete' });
      this.noteText(turn.id, request.text, { ...metadata, color, version: metadata.version + 1 });
      // A card named after its text follows the text; a renamed card keeps its name.
      const title =
        node.title === noteTitle(block.text_content ?? '') ? noteTitle(request.text) : node.title;
      const updated = {
        ...node,
        ref_id: turn.id,
        title,
        representation: { overview: title, summary: request.text.slice(0, 240) },
        updated_at: now(),
      };
      this.saveNode(updated);
      this.bump();
      return updated;
    });
  }
  // ---- Links -------------------------------------------------------------
  createLink(input: z.input<typeof CreateLinkSchema>) {
    const link = CreateLinkSchema.parse(input);
    return this.transaction(() => {
      const state = this.snapshot();
      for (const nodeId of [link.source_node_id, link.target_node_id]) {
        const node = state.nodes.find((n) => n.id === nodeId);
        if (!node) throw new DomainError('missing_node', '找不到卡片。', 404);
        if (node.visibility === 'hidden')
          throw new DomainError('deleted_node', '請先從回收桶還原卡片。', 409);
      }
      const existing = state.edges.find(
        (e) =>
          e.edge_class === 'semantic' &&
          e.provenance === 'user' &&
          ((e.source_node_id === link.source_node_id && e.target_node_id === link.target_node_id) ||
            (e.source_node_id === link.target_node_id && e.target_node_id === link.source_node_id)),
      );
      // One link per pair: linking again changes the relation instead of stacking lines.
      if (existing) return this.updateLink(existing.id, { type: link.type });
      const at = now();
      const edge: Edge = {
        id: id(),
        workspace_id: state.workspace.id,
        source_node_id: link.source_node_id,
        target_node_id: link.target_node_id,
        edge_class: 'semantic',
        type: link.type,
        direction: 'directed',
        provenance: 'user',
        confidence: null,
        confirmed: true,
        label: null,
        metadata: {},
        created_at: at,
        updated_at: at,
      };
      this.saveEdge(edge);
      this.bump();
      return edge;
    });
  }
  private userLink(edgeId: string) {
    const edge = this.snapshot().edges.find((e) => e.id === edgeId);
    if (!edge || edge.edge_class !== 'semantic' || edge.provenance !== 'user')
      throw new DomainError('missing_link', '找不到這條連結。', 404);
    return edge;
  }
  updateLink(edgeId: string, input: z.input<typeof UpdateLinkSchema>) {
    const { type } = UpdateLinkSchema.parse(input);
    return this.transaction(() => {
      const edge = this.userLink(edgeId);
      if (edge.type === type) return edge;
      const updated = { ...edge, type, updated_at: now() } as Edge;
      this.saveEdge(updated);
      this.bump();
      return updated;
    });
  }
  // Only links the person drew can be removed; structural provenance is permanent.
  deleteLink(edgeId: string) {
    return this.transaction(() => {
      this.userLink(edgeId);
      this.db.prepare('DELETE FROM edges WHERE id = ?').run(edgeId);
      this.bump();
      return { ok: true };
    });
  }
  // ---- Brainstorm ----------------------------------------------------------
  brainstormIdeas(turnId: string) {
    const state = this.snapshot();
    const turn = state.turns.find((t) => t.id === turnId);
    const set = state.context_sets.find((c) => c.id === turn?.input_context_set_id);
    if (!turn || !set?.id.startsWith('brainstorm-') || turn.status !== 'complete')
      throw new DomainError('missing_brainstorm', '找不到這次腦力激盪。', 404);
    return {
      set,
      ideas: turn.suggested_graph_updates.flatMap((proposal, index) =>
        proposal.type === 'idea' ? [{ index, ...proposal }] : [],
      ),
    };
  }
  acceptIdeas(turnId: string, input: z.input<typeof AcceptIdeasSchema>) {
    const { indexes } = AcceptIdeasSchema.parse(input);
    return this.transaction(() => {
      const { set, ideas } = this.brainstormIdeas(turnId);
      const sourceNodeId = set.selected_node_ids[0] ?? set.current_node_id;
      const state = this.snapshot();
      const source = state.nodes.find((n) => n.id === sourceNodeId);
      if (!source) throw new DomainError('missing_node', '找不到腦力激盪的來源卡片。', 404);
      const created: CanvasNode[] = [];
      let row = 0;
      for (const index of [...new Set(indexes)].sort((a, b) => a - b)) {
        const idea = ideas.find((entry) => entry.index === index);
        if (!idea) throw new DomainError('missing_idea', '找不到這個方向。', 404);
        const existing = this.snapshot().nodes.find((n) => {
          const meta = noteMetadata(noteBlock(this.snapshot(), n));
          return meta?.idea?.brainstorm_turn_id === turnId && meta.idea.index === index;
        });
        if (existing) {
          created.push(existing);
          continue;
        }
        const { node } = this.createNote(
          {
            request_id: randomUUID(),
            text: idea.prompt,
            color: 'blue',
            position: { x: source.x + source.width + 120, y: source.y + row * 260 },
          },
          {
            brainstorm_turn_id: turnId,
            index,
            prompt: idea.prompt,
            source_node_id: source.id,
            title: idea.title,
          },
          'ai',
        );
        this.structural(source.id, node.id, 'generated_from');
        created.push(node);
        row++;
      }
      this.bump();
      return created;
    });
  }
  failAnswer(turnId: string, message: string) {
    this.transaction(() => {
      const t = this.snapshot().turns.find((t) => t.id === turnId);
      if (t?.status === 'streaming') {
        this.saveTurn({ ...t, status: 'error', error: message });
        this.bump();
      }
    });
  }
  recoverInterrupted() {
    this.transaction(() => {
      const interrupted = this.db
        .prepare("SELECT payload FROM turns WHERE status = 'streaming'")
        .all();
      for (const row of interrupted) {
        const turn = TurnSchema.parse(JSON.parse(row.payload as string));
        if (turn.status !== 'streaming') continue;
        this.saveTurn({ ...turn, status: 'error', error: '服务重启中断了生成，可重试。' });
        this.bump();
      }
    });
  }
}

export {
  exportProject,
  validateProject,
  previewProject,
  importProject,
  listRecoverySnapshots,
  recoveryProject,
} from './project.ts';
// A note's card is named after the start of its text.
export const noteTitle = (text: string) =>
  text
    .replace(/[#*_>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || '筆記';
