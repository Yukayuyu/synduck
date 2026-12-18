import { useState } from 'react';
import { GitMerge, X, ArrowRight } from 'lucide-react';
import { type CanvasNode, type ContentBlock } from '@acc/domain';
import { useApi, type ClientState } from './api';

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
  const choices = nodes.map((node) => {
    const turns = state.turns.filter(
      (t) => t.conversation_id === node.ref_id && t.status === 'complete',
    );
    const blocks = turns.flatMap((turn) =>
      state.blocks.filter((b) => b.turn_id === turn.id && b.text_content?.trim()),
    );
    const assistant = blocks.filter(
      (b) => turns.find((t) => t.id === b.turn_id)?.actor === 'assistant',
    );
    return { node, blocks, initial: (assistant.at(-1) ?? blocks.at(-1))?.id ?? '' };
  });
  const [sources, setSources] = useState(() =>
    Object.fromEntries(choices.map((c) => [c.node.id, c.initial])),
  );
  const [title, setTitle] = useState('匯流：下一步');
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = choices.map((c) => c.blocks.find((b) => b.id === sources[c.node.id]));
  const submit = async () => {
    if (busy || !title.trim() || selected.some((b) => !b)) return;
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
        className="modal thought-merge"
        role="dialog"
        aria-modal="true"
        aria-labelledby="merge-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && !busy) {
            event.stopPropagation();
            onClose();
          }
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button className="modal-close" aria-label="關閉匯流" disabled={busy} onClick={onClose}>
          <X size={18} />
        </button>
        <span className="thought-kicker">CONVERGE</span>
        <h2 id="merge-title">
          <GitMerge size={22} /> 讓思路在這裡交會
        </h2>
        <p>每條思路選一段原文，帶入新的對話。原對話保持獨立，來源隨時可回看。</p>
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
          {choices.map(({ node, blocks }) => (
            <section key={node.id}>
              <label>
                <strong>{node.title}</strong>
                <select
                  aria-label={'匯流來源：' + node.title}
                  value={sources[node.id]}
                  disabled={busy}
                  onChange={(e) => setSources({ ...sources, [node.id]: e.target.value })}
                >
                  {!blocks.length && <option value="">尚無已完成的內容</option>}
                  {blocks.map((b, index) => (
                    <option key={b.id} value={b.id}>
                      {index + 1} · {b.text_content!.slice(0, 64)}
                    </option>
                  ))}
                </select>
              </label>
              <blockquote>
                {blocks.find((b) => b.id === sources[node.id])?.text_content ??
                  '請先完成這條對話，再加入匯流。'}
              </blockquote>
            </section>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <small>只帶入以上原文；建立後可預覽上下文。此操作不呼叫模型。</small>
          <button
            className="primary"
            disabled={busy || !title.trim() || selected.some((b) => !b)}
            onClick={() => void submit()}
          >
            {busy ? '正在匯流…' : '建立匯流對話'}
            <ArrowRight size={16} />
          </button>
        </footer>
      </section>
    </div>
  );
}
