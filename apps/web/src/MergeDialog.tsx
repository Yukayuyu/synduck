import { useMemo, useState } from 'react';
import { GitMerge, X, ArrowRight } from 'lucide-react';
import { type CanvasNode, type ContentBlock } from '@acc/domain';
import { useApi, type ClientState } from './api';

const labels = {
  human: '你的提問',
  assistant: 'AI 回答',
  system: 'AI 提問',
  tool: '工具結果',
};

export function MergeDialog({
  state,
  nodes,
  onClose,
  onCreated,
}: {
  state: ClientState;
  nodes: CanvasNode[];
  onClose: () => void;
  onCreated: (node: CanvasNode) => Promise<void>;
}) {
  const api = useApi();
  const choices = useMemo(() => {
    const blocks = new Map<string, ContentBlock[]>();
    for (const block of state.blocks) {
      if (!block.turn_id || !block.text_content?.trim()) continue;
      if (!blocks.has(block.turn_id)) blocks.set(block.turn_id, []);
      blocks.get(block.turn_id)!.push(block);
    }
    return nodes.map((node) => {
      const excluded = state.workspace.settings.excluded_node_ids.includes(node.id);
      const hidden = !state.nodes.some((n) => n.id === node.id && n.visibility !== 'hidden');
      const entries =
        hidden || excluded
          ? []
          : state.turns
              .filter((t) => t.conversation_id === node.ref_id && t.status === 'complete')
              .sort((a, b) => a.sequence - b.sequence)
              .flatMap((turn) =>
                (blocks.get(turn.id) ?? [])
                  .sort((a, b) => a.ordinal - b.ordinal)
                  .map((block) => ({ block, actor: turn.actor, sequence: turn.sequence })),
              );
      const latest = entries.findLast((e) => e.actor === 'assistant') ?? entries.at(-1);
      const reason = excluded ? '已從上下文排除' : hidden ? '來源已刪除' : '尚無已完成內容';
      return { node, entries, reason, initial: latest?.block.id ?? '' };
    });
  }, [state, nodes]);
  const [sources, setSources] = useState(() =>
    Object.fromEntries(choices.map((c) => [c.node.id, c.initial])),
  );
  const [title, setTitle] = useState('匯流：下一步');
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = choices.map(
    (c) => c.entries.find((e) => e.block.id === sources[c.node.id])?.block,
  );
  const ready = Boolean(title.trim()) && selected.every(Boolean);
  const submit = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    try {
      const { node } = await api<{ node: CanvasNode }>('/merges', {
        request_id: requestId,
        title: title.trim(),
        sources: (selected as ContentBlock[]).map((block) => ({
          source_block_id: block.id,
          source_content_hash: block.content_hash,
          selector: {
            type: 'text_range',
            start_char: 0,
            end_char: block.text_content!.length,
            exact: block.text_content!,
          },
        })),
      });
      await onCreated(node);
    } catch (e) {
      setError(e instanceof Error ? e.message : '匯流失敗');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <section
        className="modal thought-merge nokey"
        role="dialog"
        aria-modal="true"
        aria-label="讓思路在這裡交會"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            if (!busy) onClose();
          }
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button className="modal-close" aria-label="關閉匯流" disabled={busy} onClick={onClose}>
          <X size={18} />
        </button>
        <h2>
          <GitMerge size={20} /> 確認匯流來源
        </h2>
        <p>從 {choices.length} 條思路各選一段原文。新對話會保留來源連結。</p>
        <label className="thought-title-field">
          新對話名稱
          <input
            autoFocus
            value={title}
            maxLength={160}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <div className="thought-source-list">
          {choices.map(({ node, entries, reason }, index) => (
            <section key={node.id}>
              <label>
                <strong>
                  <span>{index + 1}</span>
                  {node.title}
                </strong>
                <select
                  aria-label={'匯流來源：' + node.title}
                  value={sources[node.id]}
                  disabled={busy || !entries.length}
                  onChange={(e) => setSources({ ...sources, [node.id]: e.target.value })}
                >
                  {!entries.length && <option value="">{reason}</option>}
                  {entries.map(({ block, actor, sequence }) => (
                    <option key={block.id} value={block.id}>
                      {sequence} · {labels[actor]} · {block.text_content!.slice(0, 64)}
                    </option>
                  ))}
                </select>
              </label>
              <blockquote tabIndex={0}>
                {selected[index]?.text_content ?? '這條思路沒有可用的原文，請返回重選。'}
              </blockquote>
            </section>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <small>建立後可預覽上下文，送出時才呼叫模型。</small>
          <button className="primary" disabled={busy || !ready} onClick={() => void submit()}>
            {busy ? '正在匯流…' : '建立匯流對話'}
            <ArrowRight size={16} />
          </button>
        </footer>
      </section>
    </div>
  );
}
