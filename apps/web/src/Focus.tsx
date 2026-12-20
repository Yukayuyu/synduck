import { useEffect, useRef, useState } from 'react';
import { useThreadPosition, type ThreadPosition } from './useThreadPosition';
import { createPortal } from 'react-dom';
import {
  X,
  GitBranch,
  Quote,
  CornerUpRight,
  ScanLine,
  Send,
  RotateCcw,
  LoaderCircle,
  SlidersHorizontal,
  Plus,
  Minus,
  Lightbulb,
  Pencil,
  MoreHorizontal,
  Copy,
} from 'lucide-react';
import {
  networkStep,
  collectionSources,
  excerptMemo,
  referenceBlock,
  noteBlock,
  noteMetadata,
  type CanvasNode,
  type ContentBlock,
  type ContextPackage,
  type Excerpt,
  type Turn,
  type ExternalOrigin,
} from '@acc/domain';
import { threadStatus, type ClientState } from './api';
import {
  NetworkOptionsRow,
  NetworkToggle,
  NetworkPath,
  NetworkProgress,
  type NetworkOptions,
  type ActiveNetwork,
  type networkIndex,
} from './Network';
import { ConversationTools } from './ConversationTools';
import { ReferenceText } from './ReferenceText';
import { MessageText } from './MessageText';
import { selectionSource } from './source-ranges';
import { ContextMenu } from './ContextMenu';
import type { MouseEvent } from 'react';

export interface SelectedText {
  block: ContentBlock;
  selector: Excerpt['selector'];
}
export interface SourceHighlight {
  blockId: string;
  start: number;
  end: number;
}
export interface ForkDraft {
  id: string;
  mode: 'fork' | 'btw';
  prompt: string;
}
interface Props {
  positions: Map<string, ThreadPosition>;
  network: NetworkOptions;
  rounds: ReturnType<typeof networkIndex>;
  networkRun?: ActiveNetwork;
  onNetworkCancel: () => void;
  active: boolean;
  inputReady: boolean;
  locked: boolean;
  onOpen: () => void;
  state: ClientState;
  node: CanvasNode;
  prompt: string;
  budget: number;
  preview: ContextPackage | null;
  busy: boolean;
  draft: string;
  pendingInput: { prompt: string; retryTurnId: string | null; contextSetId: string | null } | null;
  highlight: SourceHighlight | null;
  onClose: () => void;
  onPrompt: (value: string) => void;
  onBudget: (value: number) => void;
  onCompile: () => void;
  onSend: () => void;
  onSendDirect: () => void;
  onExcerpt: (selection: SelectedText, branch: boolean) => void;
  onBrainstormSelection: (selection: SelectedText) => void;
  onBranch: (excerpt: Excerpt) => void;
  onSource: (excerpt: Excerpt) => void;
  onInspect: (pkg: ContextPackage) => void;
  onRetry: (turnId: string) => void;
  onCancel: () => void;
  requestError: string;
  forkDrafts: ForkDraft[];
  preparingForks: boolean;
  onForkDrafts: (drafts: ForkDraft[]) => void;
  onSendForks: () => void;
  onAppendExcerpt: (selection: SelectedText) => void;
  onEditMemo: (excerpt: Excerpt) => void;
  onError: (error: unknown) => void;
  onRemoveSource: (id: string) => void;
  onOpenNode: (node: CanvasNode) => void;
  onReference: (selection: SelectedText) => void;
  onExternalSource: (origin: ExternalOrigin) => void;
  referenceSelected: boolean;
  onSelectReference: () => void;
  onAskReference: () => void;
}
export function Focus(props: Props) {
  const { state, node, busy, draft, preview, highlight, active, locked } = props;
  const { scrollRef, inputRef } = useThreadPosition(
    node.id,
    props.positions,
    active && props.inputReady,
    busy,
    draft,
    highlight,
  );
  const optionsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (!optionsRef.current?.contains(event.target as Node))
        optionsRef.current?.removeAttribute('open');
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);
  const [selectionPosition, setSelectionPosition] = useState({ left: 0, top: 0 });
  const [selection, setSelection] = useState<SelectedText | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!selection) setSelectionMenu(null);
  }, [selection]);
  const conversation = state.conversations.find((c) => c.id === node.ref_id);
  const reference = referenceBlock(state, node);
  const note = noteBlock(state, node);
  const excerpt = state.excerpts.find((e) => e.id === node.ref_id);
  const sources = excerpt ? collectionSources(state, excerpt) : [];
  const forks = state.conversations.filter(
    (c) =>
      c.fork_origin?.conversation_id === conversation?.id &&
      state.nodes.some(
        (n) => n.ref_type === 'conversation' && n.ref_id === c.id && n.visibility !== 'hidden',
      ),
  );
  const addDraft = (mode: ForkDraft['mode'], prompt = '') => {
    if (props.forkDrafts.length >= 8 || props.preparingForks || props.network.count) return;
    const id = crypto.randomUUID();
    props.onForkDrafts([...props.forkDrafts, { id, mode, prompt }]);
    requestAnimationFrame(() => {
      const editor = document.getElementById('fork-prompt-' + id);
      const list = editor?.closest('.fork-drafts');
      if (list) list.scrollTop = list.scrollHeight;
      editor?.focus({ preventScroll: true });
    });
  };
  const turns = state.turns
    .filter((t) => t.conversation_id === conversation?.id)
    .sort((a, b) => a.sequence - b.sequence);
  // A question and all its answers/retries share one reading group. The turns
  // and content blocks retain their canonical identities and exact source text.
  const exchanges: Turn[][] = [];
  for (const turn of turns) {
    if (turn.actor === 'human' || !exchanges.length) exchanges.push([]);
    exchanges.at(-1)!.push(turn);
  }
  const pending = props.pendingInput;
  const liveOutput = (
    <article className="turn assistant live-draft" aria-label="正在生成的輸出">
      <div className="turn-heading">
        <strong>輸出</strong>
        <span className="output-status">
          <LoaderCircle className="spin" size={12} />
          生成中 · 尚未保存
        </span>
        <button className="text-button" onClick={props.onCancel} aria-label="停止這段回答">
          停止
        </button>
      </div>
      <div className="message-text">
        <MessageText text={draft || '正在整理這個問題…'} />
      </div>
    </article>
  );
  const origin = state.excerpts.find((e) => e.id === conversation?.branch_origin_excerpt_id);
  useEffect(() => {
    setSelection(null);
  }, [node.id]);
  useEffect(() => {
    const clear = () => setSelection(null);
    window.addEventListener('canvas-view-changed', clear);
    window.addEventListener('resize', clear);
    return () => {
      window.removeEventListener('canvas-view-changed', clear);
      window.removeEventListener('resize', clear);
    };
  }, []);
  const capture = (element: HTMLElement, block: ContentBlock) => {
    const selected = window.getSelection();
    if (!selected || selected.isCollapsed || !selected.rangeCount) {
      setSelection(null);
      return;
    }
    const range = selected.getRangeAt(0);
    if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) {
      setSelection(null);
      return;
    }
    const picked = selectionSource(element, range, block.text_content ?? '');
    if (!picked) return;
    const { start, end, exact } = picked;
    const rect = range.getBoundingClientRect();
    setSelectionPosition({
      left: Math.max(12, Math.min(window.innerWidth - 310, rect.left)),
      top: Math.max(76, Math.min(window.innerHeight - 155, rect.bottom + 10)),
    });
    setSelection({
      block,
      selector: { type: 'text_range', start_char: start, end_char: end, exact },
    });
  };
  useEffect(() => {
    // iOS selection handles update selection without a mouseup event.
    const changed = () => {
      const selected = window.getSelection();
      if (!selected || selected.isCollapsed || !selected.anchorNode) return;
      const element = (
        selected.anchorNode instanceof Element
          ? selected.anchorNode
          : selected.anchorNode.parentElement
      )?.closest<HTMLElement>('[data-testid="content-block"]');
      if (element?.closest<HTMLElement>('.focus-panel')?.dataset.nodeId !== node.id) {
        setSelection(null);
        return;
      }
      const block = state.blocks.find((b) => `block-${b.id}` === element.id);
      if (block) capture(element, block);
    };
    document.addEventListener('selectionchange', changed);
    return () => document.removeEventListener('selectionchange', changed);
  }, [state.blocks, node.id]);
  const selectionToolbar =
    selection &&
    createPortal(
      <div
        className="selection-toolbar canvas-selection-toolbar"
        role="toolbar"
        aria-label="文字选区操作"
        style={{ left: selectionPosition.left, top: selectionPosition.top }}
      >
        <span>{selection.selector.exact.length} 字</span>
        <button
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            props.onExcerpt(selection, false);
            setSelection(null);
          }}
        >
          <Quote size={14} />
          摘录
        </button>
        <button
          aria-label="摘录并分支"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            props.onExcerpt(selection, true);
            setSelection(null);
          }}
        >
          <GitBranch size={14} />
          延伸提問
        </button>
        <button
          aria-label="從選取文字腦力激盪"
          title="腦力激盪"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            props.onBrainstormSelection(selection);
            setSelection(null);
          }}
        >
          <Lightbulb size={14} />
        </button>
        <button
          aria-label="更多選取操作"
          title="更多選取操作"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setSelectionMenu({ x: box.left, y: box.bottom });
          }}
        >
          <MoreHorizontal size={14} />
        </button>
        <button
          aria-label="引用到其他画布"
          title="引用到其他画布"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            props.onReference(selection);
            setSelection(null);
          }}
        >
          <CornerUpRight size={14} />
        </button>
        <button aria-label="取消文字選取" onClick={() => setSelection(null)}>
          <X size={14} />
        </button>
      </div>,
      document.body,
    );
  const selectionContextMenu =
    selection &&
    selectionMenu &&
    createPortal(
      <ContextMenu
        x={selectionMenu.x}
        y={selectionMenu.y}
        onClose={() => setSelectionMenu(null)}
        actions={[
          {
            label: '複製選取文字',
            icon: <Copy size={15} />,
            run: () => {
              const text = window.getSelection()?.toString() || selection.selector.exact;
              if (!navigator.clipboard) {
                props.onError(new Error('請使用鍵盤或系統選單複製文字。'));
                return;
              }
              void navigator.clipboard
                .writeText(text)
                .catch(() => props.onError(new Error('無法寫入剪貼簿，請使用鍵盤複製。')));
            },
          },
          {
            label: '追加到摘錄…',
            icon: <Plus size={15} />,
            run: () => {
              props.onAppendExcerpt(selection);
              setSelection(null);
            },
          },
          {
            label: '建立新摘錄',
            icon: <Quote size={15} />,
            run: () => {
              props.onExcerpt(selection, false);
              setSelection(null);
            },
          },
          {
            label: '從這裡延伸提問',
            icon: <GitBranch size={15} />,
            run: () => {
              props.onExcerpt(selection, true);
              setSelection(null);
            },
          },
        ]}
      />,
      document.body,
    );
  const openSelectionContextMenu = (event: MouseEvent) => {
    if (
      !selection ||
      !window.getSelection()?.toString() ||
      (event.target as Element).closest('input,textarea,[contenteditable]')
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    setSelectionMenu({ x: event.clientX, y: event.clientY });
  };
  const memoContent = (source: Excerpt) => {
    const memo = excerptMemo(state, source);
    return memo?.text_content ? (
      <aside className="excerpt-memo" aria-label="摘錄備註">
        <small>備註</small>
        <MessageText text={memo.text_content} />
      </aside>
    ) : null;
  };
  if (note)
    return (
      <section
        className={`focus-panel note-panel note-${noteMetadata(note)?.color ?? 'plain'}`}
        data-node-id={node.id}
        onContextMenu={openSelectionContextMenu}
        aria-label="筆記"
      >
        <div ref={scrollRef} className="focus-content conversation-scroll reference-scroll">
          <div
            id={'block-' + note.id}
            data-testid="content-block"
            className="message-text"
            onMouseUp={(event) => capture(event.currentTarget, note)}
          >
            <ReferenceText
              block={note}
              focused={!!highlight}
              ranges={
                highlight
                  ? [{ start: highlight.start, end: highlight.end }]
                  : state.excerpts
                      .filter((e) => e.source_block_id === note.id)
                      .map((e) => ({ start: e.selector.start_char, end: e.selector.end_char }))
              }
            />
          </div>
        </div>
        {selectionToolbar}
        {selectionContextMenu}
      </section>
    );
  if (reference)
    return (
      <section
        className="focus-panel reference-panel"
        data-node-id={node.id}
        aria-label="參考文件"
        onContextMenu={openSelectionContextMenu}
      >
        <div className="reference-actions">
          <button
            className={props.referenceSelected ? 'primary' : 'secondary'}
            aria-pressed={props.referenceSelected}
            onClick={props.onSelectReference}
          >
            {props.referenceSelected ? '移出本輪上下文' : '加入本輪上下文'}
          </button>
          <button onClick={props.onAskReference}>以此提問</button>
        </div>
        <div ref={scrollRef} className="focus-content conversation-scroll reference-scroll">
          <div
            id={'block-' + reference.id}
            data-testid="content-block"
            className="message-text"
            onMouseUp={(event) => capture(event.currentTarget, reference)}
          >
            <ReferenceText
              block={reference}
              focused={!!highlight}
              ranges={
                highlight
                  ? [{ start: highlight.start, end: highlight.end }]
                  : state.excerpts
                      .filter((e) => e.source_block_id === reference.id)
                      .map((e) => ({ start: e.selector.start_char, end: e.selector.end_char }))
              }
            />
          </div>
        </div>
        <details className="reference-origin">
          <summary>文件來源與匯入資訊</summary>
          <p>保存擷取文字。原始 PDF／DOCX 與版面未封存；長文件可 Pick 一小段再提問。</p>
          <pre>{JSON.stringify(reference.structured_data?.reference, null, 2)}</pre>
          <p>文字 SHA-256：{reference.content_hash}</p>
        </details>
        {selectionToolbar}
        {selectionContextMenu}
      </section>
    );
  return (
    <section
      className={`focus-panel ${active ? 'editing' : 'reading'} ${props.forkDrafts.length ? 'splitting-input' : ''} ${turns.length || busy ? 'has-turns' : 'empty-conversation'}`}
      data-node-id={node.id}
      data-active={active}
      onContextMenu={openSelectionContextMenu}
      aria-label={excerpt ? '摘录详情' : '对话详情'}
    >
      {active && excerpt && (
        <div className="focus-heading">
          <span className="sr-only">{excerpt ? '原文摘錄' : '在這裡繼續提問'}</span>
          <button onClick={props.onClose} aria-label="返回画布" title="收起輸入框">
            <X size={15} />
          </button>
        </div>
      )}
      <div className="focus-title">
        <h2>{node.title}</h2>
      </div>
      {excerpt ? (
        <div className="focus-content excerpt-detail">
          {!active ? (
            <blockquote>
              {sources.length > 1
                ? `${sources.length} 处摘录 · ${sources[0]?.snapshot_text}`
                : sources[0]?.snapshot_text}
            </blockquote>
          ) : (
            <div className="collection-sources" aria-label="汇合点来源">
              {sources.map((source, index) => {
                const block = state.blocks.find((b) => b.id === source.source_block_id);
                const turn = state.turns.find((t) => t.id === block?.turn_id);
                const title = state.conversations.find(
                  (c) => c.id === turn?.conversation_id,
                )?.title;
                return (
                  <div className="collection-source" key={source.id}>
                    <span className="source-number">{index + 1}</span>
                    <button
                      className="source-return"
                      aria-label={`回到来源 ${index + 1}`}
                      onClick={() =>
                        source.external_origin
                          ? props.onExternalSource(source.external_origin)
                          : props.onSource(source)
                      }
                    >
                      <blockquote>{source.snapshot_text}</blockquote>
                      <small>
                        {source.external_origin
                          ? source.external_origin.canvas_name +
                            ' · ' +
                            source.external_origin.conversation_title
                          : title}
                      </small>
                    </button>
                    <button
                      className="icon-button"
                      aria-label={`移出摘录 ${index + 1}`}
                      disabled={sources.length === 1}
                      onClick={() => props.onRemoveSource(source.id)}
                    >
                      <Minus size={14} />
                    </button>
                    {source.id !== excerpt.id && memoContent(source)}
                  </div>
                );
              })}
            </div>
          )}
          {memoContent(excerpt)}
          <div className="excerpt-actions">
            <button
              className="secondary"
              aria-label="回到来源并高亮"
              onClick={() =>
                sources[0] &&
                (sources[0].external_origin
                  ? props.onExternalSource(sources[0].external_origin)
                  : props.onSource(sources[0]))
              }
            >
              <CornerUpRight size={14} />
              回到原文
            </button>
            <button
              className="primary"
              aria-label="从摘录开始分支"
              onClick={() => props.onBranch(excerpt)}
            >
              <GitBranch size={14} />
              延伸提問
            </button>
            <button
              className="secondary"
              aria-label="編輯摘錄備註"
              onClick={() => props.onEditMemo(excerpt)}
            >
              <Pencil size={14} />
              備註
            </button>
          </div>
          {active && (
            <details>
              <summary>来源记录</summary>
              <dl>
                <dt>原文範圍</dt>
                <dd>
                  {excerpt.selector.start_char}–{excerpt.selector.end_char} · 原文快照已保存
                </dd>
                <dt>Source block</dt>
                <dd>{excerpt.source_block_id}</dd>
                <dt>SHA-256</dt>
                <dd>{excerpt.source_content_hash}</dd>
              </dl>
            </details>
          )}
        </div>
      ) : (
        <>
          {origin && (
            <button
              className="branch-origin"
              onClick={() => {
                const sources = collectionSources(state, origin);
                if (sources.length === 1) {
                  props.onSource(sources[0]);
                  return;
                }
                const target = state.nodes.find(
                  (n) => n.ref_type === 'excerpt' && n.ref_id === origin.id,
                );
                if (target) props.onOpenNode(target);
              }}
            >
              <GitBranch size={14} />
              <span>
                源自摘录 · {collectionSources(state, origin).length} 处
                <strong>{collectionSources(state, origin)[0]?.snapshot_text}</strong>
              </span>
              <CornerUpRight size={14} />
            </button>
          )}
          {conversation?.fork_origin && (
            <button
              className="fork-origin"
              onClick={() => {
                const parent = state.nodes.find(
                  (n) =>
                    n.ref_type === 'conversation' &&
                    n.ref_id === conversation.fork_origin!.conversation_id,
                );
                if (parent) props.onOpenNode(parent);
              }}
            >
              <CornerUpRight size={13} />
              <span className="sr-only">
                {conversation.fork_origin.mode === 'btw' ? '顺手问' : '分支'} · 回到主线
              </span>
            </button>
          )}
          {forks.length > 0 && (
            <details className="thread-branch-index">
              <summary
                aria-label={`${forks.length} 个分支 · ${
                  forks.filter((c) => threadStatus(state, c.id) !== '已回答').length
                } 待答`}
              >
                <GitBranch size={12} />
                {forks.length}
                {forks.some((c) => threadStatus(state, c.id) !== '已回答') && (
                  <LoaderCircle className="spin" size={11} />
                )}
              </summary>
              <div className="thread-branches">
                {forks.map((child) => (
                  <button
                    key={child.id}
                    onClick={() => {
                      const target = state.nodes.find(
                        (n) => n.ref_type === 'conversation' && n.ref_id === child.id,
                      );
                      if (target) props.onOpenNode(target);
                    }}
                  >
                    <GitBranch size={12} />
                    <span>{child.title}</span>
                    <small>{threadStatus(state, child.id)}</small>
                  </button>
                ))}
              </div>
            </details>
          )}
          <div ref={scrollRef} className="focus-content conversation-scroll">
            {exchanges.map((exchange, index) => (
              <section
                className="exchange"
                key={exchange[0].id}
                role="group"
                aria-label={`第 ${index + 1} 組問答`}
              >
                {exchange.map((turn) => {
                  const step = networkStep(turn.input_context_set_id);
                  const path = step && turn.actor === 'assistant' && active && (
                    <NetworkPath
                      steps={props.rounds.get(step.request_id)}
                      current={node.id}
                      onOpen={props.onOpenNode}
                    />
                  );
                  const generating =
                    busy && (turn.id === pending?.retryTurnId || turn.status === 'streaming');
                  return (
                    <article
                      key={turn.id}
                      className={`turn ${turn.actor}`}
                      data-testid={`turn-${turn.actor}`}
                    >
                      {step?.stage !== 'planning' && path}
                      {turn.actor === 'system' && <div className="ai-prompt-label">AI 提問</div>}
                      <div className="turn-heading">
                        {turn.actor === 'human' && (
                          <span className="exchange-index">
                            {String(index + 1).padStart(2, '0')}
                          </span>
                        )}
                        <strong>
                          {turn.actor === 'human'
                            ? '輸入'
                            : turn.actor === 'assistant'
                              ? '輸出'
                              : turn.actor === 'tool'
                                ? '工具'
                                : '指示'}
                        </strong>
                        {generating ? (
                          <span className="output-status">
                            <LoaderCircle className="spin" size={12} />
                            生成中 · 尚未保存
                            <button
                              className="text-button"
                              onClick={props.onCancel}
                              aria-label="停止這段回答"
                            >
                              停止
                            </button>
                          </span>
                        ) : (
                          turn.model_provider === 'demo' && (
                            <span className="output-status">本地演示</span>
                          )
                        )}
                        <time>
                          {new Date(turn.created_at).toLocaleTimeString('zh-CN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </time>
                      </div>
                      {turn.actor === 'assistant' && turn.model_provider === 'codex' && (
                        <ConversationTools
                          turnId={turn.id}
                          streaming={turn.status === 'streaming'}
                        />
                      )}
                      {!generating &&
                        state.blocks
                          .filter((b) => b.turn_id === turn.id)
                          .sort((a, b) => a.ordinal - b.ordinal)
                          .map((block) => {
                            const text = block.text_content || '';
                            const marked = highlight?.blockId === block.id;
                            return (
                              <div
                                id={`block-${block.id}`}
                                data-testid="content-block"
                                key={block.id}
                                className="message-text"
                                onMouseUp={(event) => capture(event.currentTarget, block)}
                              >
                                <MessageText
                                  text={text}
                                  markdown={turn.actor === 'assistant'}
                                  focused={marked}
                                  ranges={
                                    marked
                                      ? [{ start: highlight.start, end: highlight.end }]
                                      : state.excerpts
                                          .filter((e) => e.source_block_id === block.id)
                                          .map((e) => ({
                                            start: e.selector.start_char,
                                            end: e.selector.end_char,
                                          }))
                                  }
                                />
                              </div>
                            );
                          })}
                      {turn.status === 'error' && !generating && (
                        <div className="generation-error" role="alert">
                          <p>{turn.error}</p>
                          {!step && (
                            <button
                              className="text-button"
                              disabled={locked}
                              onClick={() => props.onRetry(turn.id)}
                            >
                              <RotateCcw size={13} />
                              使用原上下文重试
                            </button>
                          )}
                        </div>
                      )}
                      {turn.status === 'streaming' && !busy && (
                        <p className="muted">回答仍在生成，请稍后刷新。</p>
                      )}
                      {generating && (
                        <div className="message-text live-draft">
                          <MessageText text={draft || '正在整理這個問題…'} />
                        </div>
                      )}
                      {turn.actor === 'assistant' && !generating && (
                        <button
                          className="turn-context text-button"
                          onClick={() => {
                            const pkg = state.packages.find(
                              (p) => p.context_set_id === turn.input_context_set_id,
                            );
                            if (pkg) props.onInspect(pkg);
                          }}
                        >
                          <ScanLine size={12} />
                          <span className="sr-only">查看本轮上下文</span>
                        </button>
                      )}
                      {step?.stage === 'planning' && path}
                      {!step && forks.some((c) => c.fork_origin?.turn_id === turn.id) && (
                        <div className="thread-branches" aria-label="此处分支">
                          {forks
                            .filter((c) => c.fork_origin?.turn_id === turn.id)
                            .map((child) => {
                              const status = threadStatus(state, child.id);
                              return (
                                <button
                                  key={child.id}
                                  onClick={() => {
                                    const target = state.nodes.find(
                                      (n) => n.ref_type === 'conversation' && n.ref_id === child.id,
                                    );
                                    if (target) props.onOpenNode(target);
                                  }}
                                >
                                  <GitBranch size={12} />
                                  <span>{child.title}</span>
                                  <small>{status}</small>
                                </button>
                              );
                            })}
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            ))}
            {busy &&
              pending &&
              !pending.retryTurnId &&
              !turns.some(
                (turn) =>
                  turn.actor === 'assistant' && turn.input_context_set_id === pending.contextSetId,
              ) && (
                <section
                  className="exchange pending-exchange"
                  role="group"
                  aria-label={`第 ${exchanges.length + 1} 組問答`}
                >
                  <article className="turn human">
                    <div className="turn-heading">
                      <span className="exchange-index">
                        {String(exchanges.length + 1).padStart(2, '0')}
                      </span>
                      <strong>輸入</strong>
                    </div>
                    <div className="message-text">{pending.prompt}</div>
                  </article>
                  {liveOutput}
                </section>
              )}
          </div>
          {active && props.networkRun && (
            <NetworkProgress run={props.networkRun} cancel={props.onNetworkCancel} />
          )}
          {props.requestError && (
            <p className="generation-error" role="alert">
              {props.requestError}
            </p>
          )}
          {selectionToolbar}
          {selectionContextMenu}
          {active ? (
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                e.currentTarget.querySelector('details')?.removeAttribute('open');
                if (!props.network.count) props.onCompile();
              }}
            >
              <div className="composer-heading">
                <span>接續輸入</span>
                <button
                  type="button"
                  onClick={props.onClose}
                  aria-label="返回画布"
                  title="收起輸入框"
                >
                  <X size={14} />
                </button>
              </div>
              <label className="sr-only" htmlFor={`prompt-${node.id}`}>
                你的问题
              </label>
              <textarea
                ref={inputRef}
                id={`prompt-${node.id}`}
                placeholder="提問…"
                value={props.prompt}
                onChange={(e) => props.onPrompt(e.target.value)}
                onKeyDown={(event) => {
                  // Never act on Enter while an input method is composing text.
                  if (
                    event.key !== 'Enter' ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229 ||
                    event.shiftKey ||
                    event.ctrlKey ||
                    event.altKey ||
                    event.metaKey
                  )
                    return;
                  if (locked || props.preparingForks) {
                    event.preventDefault();
                    return;
                  }
                  const input = event.currentTarget;
                  const atEnd =
                    input.selectionStart === input.value.length &&
                    input.selectionEnd === input.value.length;
                  const match =
                    atEnd && !props.network.count && props.forkDrafts.length < 8
                      ? /(?:^|\n)\/(fork|btw)(?:[ \t]+([^\n]*))?$/.exec(input.value)
                      : null;
                  if (match) {
                    event.preventDefault();
                    props.onPrompt(input.value.slice(0, match.index));
                    addDraft(match[1] as ForkDraft['mode'], match[2] ?? '');
                    return;
                  }
                  // Enter sends, Shift+Enter starts a new line. Touch keyboards have
                  // no convenient Shift, so there Enter keeps adding lines.
                  if (window.matchMedia('(pointer: coarse)').matches) return;
                  event.preventDefault();
                  if (props.forkDrafts.length) {
                    if (props.forkDrafts.every((d) => d.prompt.trim())) props.onSendForks();
                  } else if (preview) {
                    if (preview.sendable) props.onSend();
                  } else if (props.prompt.trim()) props.onSendDirect();
                }}
                readOnly={locked || props.preparingForks}
                rows={2}
                maxLength={32000}
              />
              <div className="fork-drafts">
                {props.forkDrafts.map((entry, index) => (
                  <div className="fork-draft" key={entry.id}>
                    <div className="fork-draft-heading">
                      <select
                        aria-label={`分支方式 ${index + 1}`}
                        value={entry.mode}
                        disabled={props.preparingForks}
                        onChange={(event) =>
                          props.onForkDrafts(
                            props.forkDrafts.map((d) =>
                              d.id === entry.id
                                ? { ...d, mode: event.target.value as ForkDraft['mode'] }
                                : d,
                            ),
                          )
                        }
                      >
                        <option value="fork">分支 /fork</option>
                        <option value="btw">顺手问 /btw</option>
                      </select>
                      <button
                        type="button"
                        aria-label={`移除分支问题 ${index + 1}`}
                        disabled={props.preparingForks}
                        onClick={() =>
                          props.onForkDrafts(props.forkDrafts.filter((d) => d.id !== entry.id))
                        }
                      >
                        <X size={13} />
                      </button>
                    </div>
                    <textarea
                      id={'fork-prompt-' + entry.id}
                      aria-label={`分支问题 ${index + 1}`}
                      rows={2}
                      value={entry.prompt}
                      readOnly={props.preparingForks}
                      maxLength={32000}
                      placeholder="这个问题单独回答，也能继续追问…"
                      onChange={(event) =>
                        props.onForkDrafts(
                          props.forkDrafts.map((d) =>
                            d.id === entry.id ? { ...d, prompt: event.target.value } : d,
                          ),
                        )
                      }
                    />
                  </div>
                ))}
              </div>
              <NetworkOptionsRow {...props.network} />
              <div className="composer-bottom">
                <details className="fork-add">
                  <summary aria-label="添加分支问题" title="添加分支问题">
                    <Plus size={17} />
                  </summary>
                  <div className="fork-add-menu">
                    <button
                      type="button"
                      disabled={
                        props.forkDrafts.length >= 8 ||
                        props.preparingForks ||
                        !!props.network.count
                      }
                      onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        addDraft('fork');
                      }}
                    >
                      分支 /fork
                    </button>
                    <button
                      type="button"
                      disabled={
                        props.forkDrafts.length >= 8 ||
                        props.preparingForks ||
                        !!props.network.count
                      }
                      onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        addDraft('btw');
                      }}
                    >
                      顺手问 /btw
                    </button>
                  </div>
                </details>
                <details
                  className="composer-settings"
                  ref={optionsRef}
                  onToggle={(event) => {
                    const details = event.currentTarget;
                    if (!details.open) return;
                    const panel = details.querySelector<HTMLElement>('.composer-options');
                    const top = details.getBoundingClientRect().top;
                    details.dataset.placement =
                      top - (panel?.getBoundingClientRect().height ?? 0) < 70 ? 'below' : 'above';
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.removeAttribute('open');
                      event.currentTarget.querySelector('summary')?.focus({ preventScroll: true });
                    }
                  }}
                >
                  <summary aria-label="提问选项" title="预览上下文与预算">
                    <SlidersHorizontal size={16} />
                    <span className="sr-only">选项</span>
                  </summary>
                  <div className="composer-options">
                    <label>
                      上下文预算
                      <select
                        aria-label="上下文预算"
                        value={props.budget}
                        onChange={(e) => props.onBudget(Number(e.target.value))}
                        disabled={locked}
                      >
                        <option value={2000}>2,000</option>
                        <option value={6000}>6,000</option>
                        <option value={10000}>10,000</option>
                      </select>
                    </label>
                    <button
                      type="submit"
                      className="secondary"
                      disabled={
                        locked ||
                        props.preparingForks ||
                        !!props.network.count ||
                        props.forkDrafts.length > 0 ||
                        !props.prompt.trim()
                      }
                    >
                      <ScanLine size={14} />
                      预览上下文
                    </button>
                  </div>
                </details>
                {!preview && !props.forkDrafts.length && !busy && (
                  <NetworkToggle {...props.network} />
                )}
                {props.forkDrafts.length ? (
                  <button
                    type="button"
                    className="primary"
                    onClick={props.onSendForks}
                    disabled={
                      props.preparingForks || props.forkDrafts.some((d) => !d.prompt.trim())
                    }
                  >
                    <Send size={14} />
                    <span className="sr-only">分别发送 </span>
                    {props.forkDrafts.length + (!busy && props.prompt.trim() ? 1 : 0)}
                  </button>
                ) : preview ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={locked || !preview.sendable}
                    onClick={props.onSend}
                  >
                    <Send size={14} />
                    <span className="sr-only">发送此上下文</span>
                  </button>
                ) : (
                  <div className="composer-send-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={locked || !props.prompt.trim()}
                      onClick={props.onSendDirect}
                    >
                      <Send size={14} />
                      <span className="sr-only">傳送</span>
                    </button>
                  </div>
                )}
              </div>
            </form>
          ) : (
            <button className="continue-on-canvas secondary" onClick={props.onOpen}>
              <span className="sr-only">繼續提問</span>
              <span aria-hidden="true">提問…</span>
              <Send size={14} />
            </button>
          )}
        </>
      )}
    </section>
  );
}
