import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, GitBranch, GitMerge, Search, Sparkles, X, Network } from 'lucide-react';
import type { CanvasNode } from '@acc/domain';
import type { ClientState } from './api';
import { thoughtGraph, thoughtPath } from './thought-graph';
import './thought-map.css';

export function ThoughtMap({
  state,
  activeId,
  running,
  onOpen,
  onClose,
  onMerge,
  onFork,
  onExplore,
}: {
  state: ClientState;
  activeId: string | null;
  running: Set<string>;
  onOpen: (node: CanvasNode) => void;
  onClose: () => void;
  onMerge: (nodes: CanvasNode[]) => void;
  onFork: (node: CanvasNode, prompt: string) => Promise<void>;
  onExplore: (node: CanvasNode) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const marker = useId().replace(/:/g, '');
  const thoughts = useMemo(() => thoughtGraph(state), [state]);
  const [query, setQuery] = useState('');
  const [topic, setTopic] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [focus, setFocus] = useState(activeId ?? '');
  const [forking, setForking] = useState(false);
  const [question, setQuestion] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const topics = thoughts.filter((t) => t.topic === t.node.id);
  const visible = thoughts.filter(
    (t) =>
      (!topic || t.topic === topic) &&
      t.node.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  useEffect(() => {
    const container = scroller.current;
    if (!container) return;
    const center = () => {
      const tile = container.querySelector<HTMLElement>(`[data-thought-id="${CSS.escape(focus)}"]`);
      if (tile)
        container.scrollTo({
          left: Math.max(0, tile.offsetLeft - (container.clientWidth - tile.clientWidth) / 2),
          top: Math.max(0, tile.offsetTop - (container.clientHeight - tile.clientHeight) / 2),
        });
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(container);
    return () => observer.disconnect();
  }, [focus, topic, query]);
  const current = thoughts.find((t) => t.node.id === focus);
  const path = thoughtPath(thoughts, focus);
  const blocked = new Set(state.workspace.settings.excluded_node_ids);
  const chosen = thoughts.filter((t) => picked.includes(t.node.id) && !blocked.has(t.node.id));
  const toggle = (id: string) =>
    setPicked((ids) =>
      ids.includes(id) ? ids.filter((key) => key !== id) : ids.length < 8 ? [...ids, id] : ids,
    );
  const positions = new Map<string, { x: number; y: number }>();
  const rows = new Map<number, number>();
  for (const t of visible) {
    const row = rows.get(t.depth) ?? 0;
    positions.set(t.node.id, { x: t.depth * 246 + 24, y: row * 100 + 28 });
    rows.set(t.depth, row + 1);
  }
  const width = Math.max(680, ...visible.map((t) => t.depth * 246 + 270));
  const height = Math.max(250, ...[...rows.values()].map((n) => n * 100 + 25));
  const siblings =
    current?.children
      .map((id) => thoughts.find((t) => t.node.id === id)!)
      .filter((t) => !blocked.has(t.node.id)) ?? [];
  const fork = async () => {
    if (!current || !question.trim() || working) return;
    setWorking(true);
    setError('');
    try {
      await onFork(current.node, question.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : '分支建立失敗');
    } finally {
      setWorking(false);
    }
  };
  return (
    <section
      className="thought-map nokey"
      aria-label="思路圖"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !working) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <div>
          <span className="thought-kicker">SYNDUCK / THOUGHT ATLAS</span>
          <h2>把思路，看成一張網。</h2>
          <p>從哪裡開始，向哪裡展開，又在哪裡交會。</p>
        </div>
        <button className="icon-button" aria-label="關閉思路圖" onClick={onClose}>
          <X size={20} />
        </button>
      </header>
      <div className="thought-map-tools">
        <label className="thought-search">
          <Search size={15} />
          <input
            autoFocus
            aria-label="搜尋思路"
            placeholder="尋找一條思路…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select aria-label="思路群組" value={topic} onChange={(e) => setTopic(e.target.value)}>
          <option value="">所有脈絡 · {topics.length}</option>
          {topics.map((t) => (
            <option key={t.node.id} value={t.node.id}>
              {t.node.title}
            </option>
          ))}
        </select>
      </div>
      <div className="thought-legend">
        <span>
          <i />
          起點
        </span>
        <span>
          <GitBranch size={12} />
          分支
        </span>
        <span>
          <GitMerge size={12} />
          匯流
        </span>
        <small>依來源關係分組 · 點選看脈絡，雙擊回到對話</small>
      </div>
      <div ref={scroller} className="thought-map-scroll" tabIndex={0} aria-label="對話網狀總覽">
        {visible.length ? (
          <div className="thought-map-stage" style={{ width, height }}>
            <svg width={width} height={height} aria-hidden="true">
              <defs>
                <marker
                  id={marker}
                  markerWidth="7"
                  markerHeight="7"
                  refX="6"
                  refY="3.5"
                  orient="auto"
                >
                  <path d="M0,0 L7,3.5 L0,7" fill="currentColor" />
                </marker>
              </defs>
              {visible.flatMap((t) =>
                t.parents.map((id) => {
                  const a = positions.get(id),
                    b = positions.get(t.node.id);
                  if (!a || !b) return null;
                  const highlighted = path.has(id) && path.has(t.node.id);
                  return (
                    <path
                      key={id + t.node.id}
                      className={highlighted ? 'path-active' : ''}
                      d={`M${a.x + 202},${a.y + 33} C${a.x + 228},${a.y + 33} ${b.x - 26},${b.y + 33} ${b.x},${b.y + 33}`}
                      markerEnd={`url(#${marker})`}
                    />
                  );
                }),
              )}
            </svg>
            {visible.map((t) => {
              const position = positions.get(t.node.id)!;
              return (
                <div
                  key={t.node.id}
                  data-thought-id={t.node.id}
                  className={`thought-tile ${t.kind} ${focus === t.node.id ? 'focused' : ''} ${path.has(t.node.id) ? 'on-path' : ''} ${blocked.has(t.node.id) ? 'is-excluded' : ''}`}
                  style={{ left: position.x, top: position.y }}
                >
                  <button
                    className="thought-tile-main"
                    aria-label={'查看思路：' + t.node.title}
                    aria-pressed={focus === t.node.id}
                    onClick={() => {
                      setFocus(t.node.id);
                      setForking(false);
                    }}
                    onDoubleClick={() => onOpen(t.node)}
                  >
                    <span>
                      {t.kind === 'merge' ? (
                        <GitMerge size={12} />
                      ) : t.kind === 'branch' ? (
                        <GitBranch size={12} />
                      ) : (
                        <Network size={12} />
                      )}{' '}
                      {t.kind === 'merge' ? '匯流' : t.kind === 'branch' ? '分支' : '起點'}
                      {running.has(t.node.ref_id) && <i className="thought-live" />}
                    </span>
                    <strong>{t.node.title}</strong>
                  </button>
                  <input
                    type="checkbox"
                    aria-label={'選取思路：' + t.node.title}
                    checked={picked.includes(t.node.id)}
                    disabled={
                      blocked.has(t.node.id) || (!picked.includes(t.node.id) && picked.length >= 8)
                    }
                    onChange={() => toggle(t.node.id)}
                  />
                </div>
              );
            })}
          </div>
        ) : (
          <div className="thought-empty">
            <Network size={28} />
            <h3>{query ? '沒有符合的思路' : '每個想法，都可以是起點。'}</h3>
            <p>
              {query
                ? '試試其他關鍵字，或查看所有脈絡。'
                : '先開始一段對話，再從重要的文字展開分支。'}
            </p>
          </div>
        )}
      </div>
      <div className="thought-detail">
        {current ? (
          <>
            <div className="thought-detail-heading">
              <div>
                <span className="thought-kicker">
                  {current.parents.length + current.outsideSources
                    ? `${current.parents.length + current.outsideSources} 條來源 · ${current.children.length} 條延伸`
                    : `思路起點 · ${current.children.length} 條延伸`}
                </span>
                <h3>{current.node.title}</h3>
              </div>
              <button onClick={() => onOpen(current.node)}>
                進入對話
                <ArrowUpRight size={15} />
              </button>
            </div>
            {current.parents.length > 0 && (
              <nav className="thought-parents" aria-label="思路來源">
                來自
                {current.parents.map((id) => (
                  <button key={id} onClick={() => setFocus(id)}>
                    {thoughts.find((t) => t.node.id === id)?.node.title}
                  </button>
                ))}
              </nav>
            )}
            {current.outsideSources > 0 && (
              <p className="thought-outside">
                另有 {current.outsideSources} 個摘錄或圖外來源，進入對話查看原文與可用狀態。
              </p>
            )}
            <div className="thought-next">
              <button disabled={blocked.has(current.node.id)} onClick={() => setForking(!forking)}>
                <GitBranch size={15} />
                從這裡分支
              </button>
              <button
                disabled={blocked.has(current.node.id) || running.has(current.node.ref_id)}
                onClick={() => onExplore(current.node)}
              >
                <Sparkles size={15} />
                探索下一步
              </button>
              {siblings.length >= 2 && (
                <button
                  onClick={() => {
                    setPicked(siblings.slice(0, 8).map((t) => t.node.id));
                  }}
                >
                  <GitMerge size={15} />
                  比較 {Math.min(siblings.length, 8)} 條延伸
                </button>
              )}
            </div>
            {forking && (
              <form
                className="thought-fork"
                onSubmit={(e) => {
                  e.preventDefault();
                  void fork();
                }}
              >
                <input
                  autoFocus
                  aria-label="分支問題"
                  placeholder="換個角度，你想追問什麼？"
                  value={question}
                  maxLength={32000}
                  disabled={working}
                  onChange={(e) => setQuestion(e.target.value)}
                />
                <button className="primary" disabled={working || !question.trim()}>
                  {working ? '建立中…' : '建立分支'}
                </button>
                <small>保留目前背景，先建立草稿；由你決定何時送出。</small>
              </form>
            )}
          </>
        ) : (
          <p>選一條思路，查看它的來源與下一步。</p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer>
        <span>
          {chosen.length
            ? `已選 ${chosen.length} 條思路`
            : `${thoughts.length} 條思路 · 勾選兩條以上，讓觀點交會`}
          <small>探索會先產生建議，接受後才加入畫布。</small>
        </span>
        <div>
          {picked.length > 0 && <button onClick={() => setPicked([])}>清除</button>}
          <button
            className="primary"
            disabled={chosen.length < 2}
            onClick={() => onMerge(chosen.map((t) => t.node))}
          >
            <GitMerge size={16} />
            匯流並繼續
          </button>
        </div>
      </footer>
    </section>
  );
}
