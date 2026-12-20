import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowRight,
  ArrowUpRight,
  Crosshair,
  GitBranch,
  GitMerge,
  LayoutGrid,
  MessageSquare,
  Minus,
  Network,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { CanvasNode } from '@acc/domain';
import type { ClientState } from './api';
import {
  layoutThoughts,
  matchingThoughts,
  thoughtGraph,
  thoughtPath,
  type Thought,
} from './thought-graph';
import './thought-map.css';

const kinds = {
  root: { name: '起點', Icon: MessageSquare },
  branch: { name: '分支', Icon: GitBranch },
  merge: { name: '匯流', Icon: GitMerge },
};

function Kind({ thought }: { thought: Thought }) {
  const { name, Icon } = kinds[thought.kind];
  return (
    <span className={`thought-kind ${thought.kind}`}>
      <Icon size={13} />
      {thought.node.created_by === 'ai' && 'AI '}
      {name}
    </span>
  );
}

function centerTile(container: HTMLElement | null, id: string) {
  const tile = container?.querySelector<HTMLElement>(`[data-thought-id="${CSS.escape(id)}"]`);
  if (!container || !tile) return;
  const frame = container.getBoundingClientRect(),
    item = tile.getBoundingClientRect();
  container.scrollBy({
    left: item.left - frame.left - (container.clientWidth - item.width) / 2,
    top: item.top - frame.top - (container.clientHeight - item.height) / 2,
  });
}

export function ThoughtMap({
  state,
  activeId,
  running,
  onOpen,
  onChat,
  onClose,
  onMerge,
  onFork,
  onExplore,
}: {
  state: ClientState;
  activeId: string | null;
  running: Set<string>;
  onOpen: (node: CanvasNode) => void;
  onChat?: (node: CanvasNode) => void;
  onClose: () => void;
  onMerge: (nodes: CanvasNode[]) => void;
  onFork: (node: CanvasNode, prompt: string) => Promise<void>;
  onExplore: (node: CanvasNode) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const marker = useId().replace(/:/g, '');
  const narrow = useMemo(() => matchMedia('(max-width: 720px)'), []);
  const [vertical, setVertical] = useState(narrow.matches);
  const [zoom, setZoom] = useState(100);
  const thoughts = useMemo(() => thoughtGraph(state), [state]);
  const byId = useMemo(() => new Map(thoughts.map((t) => [t.node.id, t])), [thoughts]);
  const [query, setQuery] = useState('');
  const [topic, setTopic] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [focus, setFocus] = useState(activeId ?? '');
  const [forking, setForking] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const topics = thoughts.filter((t) => t.topic === t.node.id);
  const visible = useMemo(() => matchingThoughts(thoughts, topic, query), [thoughts, topic, query]);
  const current = visible.find((t) => t.node.id === focus) ?? visible[0];
  const currentId = current?.node.id ?? '';
  const question = drafts[currentId] ?? '';
  const path = useMemo(() => thoughtPath(thoughts, currentId), [thoughts, currentId]);
  const graph = useMemo(() => layoutThoughts(visible, vertical), [visible, vertical]);
  const scale = zoom / 100;
  useEffect(() => {
    const update = () => setVertical(narrow.matches);
    narrow.addEventListener('change', update);
    return () => narrow.removeEventListener('change', update);
  }, [narrow]);
  useEffect(() => {
    const container = scroller.current;
    if (!container) return;
    const center = () => centerTile(container, currentId);
    center();
    const observer = new ResizeObserver(center);
    observer.observe(container);
    return () => observer.disconnect();
  }, [currentId, topic, query, vertical, zoom]);
  useEffect(() => {
    panel.current?.scrollTo({ top: 0 });
  }, [currentId]);

  const blocked = new Set(state.workspace.settings.excluded_node_ids);
  const available = useMemo(() => {
    const text = new Set(state.blocks.filter((b) => b.text_content?.trim()).map((b) => b.turn_id));
    return new Set(
      state.turns
        .filter((t) => t.status === 'complete' && text.has(t.id))
        .map((t) => t.conversation_id),
    );
  }, [state]);
  const eligible = (t: Thought) => !blocked.has(t.node.id) && available.has(t.node.ref_id);
  const chosen = picked.flatMap((id) => byId.get(id) ?? []).filter(eligible);
  const selected = chosen.map((t) => t.node.id);
  const toggle = (id: string) =>
    setPicked(selected.includes(id) ? selected.filter((key) => key !== id) : [...selected, id]);
  const siblings = current?.children.map((id) => byId.get(id)!).filter(eligible) ?? [];
  const navigate = (id: string) => {
    if (!visible.some((t) => t.node.id === id)) setQuery('');
    setFocus(id);
    setForking(false);
    setError('');
  };
  const fork = async () => {
    if (!current || !question.trim() || working || blocked.has(currentId)) return;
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
  const connections = (label: string, ids: string[]) =>
    ids.length > 0 && (
      <nav className="thought-links" aria-label={label}>
        <strong>
          {label} · {ids.length}
        </strong>
        {ids.map((id) => {
          const t = byId.get(id)!;
          const Arrow = label === '思路來源' ? ArrowUp : ArrowRight;
          return (
            <button key={id} onClick={() => navigate(id)} title={t.node.title}>
              <Arrow size={14} />
              <span>{t.node.title}</span>
              {blocked.has(id) && <small>已排除</small>}
            </button>
          );
        })}
      </nav>
    );

  const controls = visible.length > 0 && (
    <div className="thought-zoom">
      <button aria-label="縮小思路圖" disabled={zoom <= 50} onClick={() => setZoom(zoom - 10)}>
        <Minus size={15} />
      </button>
      <button aria-label="還原思路圖大小" onClick={() => setZoom(100)}>
        {zoom}%
      </button>
      <button aria-label="放大思路圖" disabled={zoom >= 150} onClick={() => setZoom(zoom + 10)}>
        <Plus size={15} />
      </button>
      <button aria-label="定位目前思路" onClick={() => centerTile(scroller.current, currentId)}>
        <Crosshair size={15} />
      </button>
    </div>
  );
  return (
    <div className="thought-overlay" onClick={working ? undefined : onClose}>
      <section
        className="thought-map nokey"
        aria-label="思路圖"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
          event.stopPropagation();
          if (working) return;
          if (forking) setForking(false);
          else onClose();
        }}
      >
        <header>
          <h2>
            <Network size={20} /> 思路圖
          </h2>
          {vertical && controls}
          <div className="thought-map-tools">
            <div className="thought-search">
              <Search size={16} />
              <input
                type="text"
                autoFocus={!vertical}
                aria-label="搜尋思路"
                placeholder="搜尋標題、提問或摘錄"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setForking(false);
                  setError('');
                }}
              />
              {query && (
                <button aria-label="清空搜尋" onClick={() => setQuery('')}>
                  <X size={15} />
                </button>
              )}
            </div>
            <select
              aria-label="思路群組"
              value={topic}
              onChange={(e) => {
                setTopic(e.target.value);
                setForking(false);
                setError('');
              }}
            >
              <option value="">全部脈絡 · {topics.length}</option>
              {topics.map((t) => (
                <option key={t.node.id} value={t.node.id}>
                  {t.node.title}
                </option>
              ))}
            </select>
          </div>
          <button
            className="thought-close"
            aria-label="關閉思路圖"
            disabled={working}
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </header>
        <div className="thought-body">
          <div className="thought-view">
            <div
              ref={scroller}
              className="thought-map-scroll"
              tabIndex={0}
              aria-label="對話網狀總覽"
            >
              {visible.length ? (
                <div
                  className="thought-map-frame"
                  style={{ width: graph.width * scale, height: graph.height * scale }}
                >
                  <div
                    className="thought-map-stage"
                    style={{
                      width: graph.width,
                      height: graph.height,
                      transform: `scale(${scale})`,
                    }}
                  >
                    <svg width={graph.width} height={graph.height} aria-hidden="true">
                      <defs>
                        {['base', 'active'].map((name) => (
                          <marker
                            key={name}
                            id={marker + name}
                            markerWidth="6"
                            markerHeight="6"
                            refX="5"
                            refY="3"
                            orient="auto"
                          >
                            <path className={name} d="M0,0 L6,3 L0,6 Z" />
                          </marker>
                        ))}
                      </defs>
                      {graph.edges.map(({ from, to, path: route }) => {
                        const highlighted = path.has(from) && path.has(to);
                        return (
                          <path
                            key={from + ':' + to}
                            className={highlighted ? 'active' : 'base'}
                            strokeDasharray={
                              blocked.has(from) || blocked.has(to) ? '4 4' : undefined
                            }
                            d={route}
                            markerEnd={`url(#${marker}${highlighted ? 'active' : 'base'})`}
                          />
                        );
                      })}
                    </svg>
                    {visible.map((t) => {
                      const { node } = t;
                      const { x, y } = graph.positions.get(node.id)!;
                      const reason = blocked.has(node.id)
                        ? '已排除'
                        : !available.has(node.ref_id)
                          ? '尚無已完成內容'
                          : selected.length >= 8 && !selected.includes(node.id)
                            ? '最多選取 8 條'
                            : '';
                      return (
                        <div
                          key={node.id}
                          data-thought-id={node.id}
                          className={`thought-tile ${currentId === node.id ? 'focused' : ''} ${path.has(node.id) ? 'on-path' : ''} ${blocked.has(node.id) ? 'is-excluded' : ''}`}
                          style={{
                            left: x,
                            top: y,
                            width: graph.tileWidth,
                            height: graph.tileHeight,
                          }}
                        >
                          <button
                            className="thought-tile-main"
                            aria-label={'查看思路：' + node.title}
                            aria-pressed={currentId === node.id}
                            onClick={() => navigate(node.id)}
                            onDoubleClick={() => (onChat ?? onOpen)(node)}
                          >
                            <span className="thought-meta">
                              <Kind thought={t} />
                              {!blocked.has(node.id) && running.has(node.ref_id) && (
                                <small className="thought-live">生成中</small>
                              )}
                              {blocked.has(node.id) && <small>已排除</small>}
                            </span>
                            <strong>{node.title}</strong>
                            <span className="thought-excerpt">
                              {t.preview && t.preview.text.trim() !== node.title.trim()
                                ? t.preview.text
                                : t.children.length
                                  ? `${t.children.length} 條延伸`
                                  : (t.preview?.label ?? '尚未提問')}
                            </span>
                          </button>
                          <label title={reason || '選取這條思路以匯流'}>
                            <input
                              type="checkbox"
                              aria-label={'選取思路：' + node.title}
                              checked={selected.includes(node.id)}
                              disabled={Boolean(reason)}
                              onChange={() => toggle(node.id)}
                            />
                          </label>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="thought-empty">
                  <Network size={28} />
                  <h3>{thoughts.length ? '沒有符合的思路' : '尚無對話'}</h3>
                  {thoughts.length ? (
                    <button
                      onClick={() => {
                        setTopic('');
                        setQuery('');
                      }}
                    >
                      清除篩選
                    </button>
                  ) : (
                    <button onClick={onClose}>返回工作區</button>
                  )}
                </div>
              )}
            </div>
            {!vertical && controls}
          </div>
          {current && (
            <aside className="thought-detail" ref={panel} aria-label="思路詳情">
              <div className="thought-meta">
                <Kind thought={current} />
                {blocked.has(currentId) && <small>已從上下文排除</small>}
                {running.has(current.node.ref_id) && (
                  <small className="thought-live">正在生成</small>
                )}
              </div>
              <h3>{current.node.title}</h3>
              {current.preview && (
                <p className="thought-preview">
                  <strong>{current.preview.label}</strong>
                  {current.preview.text}
                </p>
              )}
              <div className="thought-next">
                <button onClick={() => (onChat ?? onOpen)(current.node)}>
                  進入對話
                  <ArrowUpRight size={15} />
                </button>
                {onChat && (
                  <button aria-label="在畫布中定位" onClick={() => onOpen(current.node)}>
                    <LayoutGrid size={15} /> 在畫布查看
                  </button>
                )}
                <button
                  aria-expanded={forking}
                  disabled={blocked.has(currentId)}
                  onClick={() => setForking(!forking)}
                >
                  <GitBranch size={15} /> 從這裡分支
                </button>
                <button
                  title="先產生方向建議，選擇後才加入畫布"
                  disabled={blocked.has(currentId) || running.has(current.node.ref_id)}
                  onClick={() => onExplore(current.node)}
                >
                  <Sparkles size={15} /> 探索下一步
                </button>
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
                    placeholder="想追問什麼？"
                    value={question}
                    maxLength={32000}
                    disabled={working}
                    onChange={(e) => setDrafts({ ...drafts, [currentId]: e.target.value })}
                  />
                  <small>保留背景，先存為草稿</small>
                  <button
                    className="primary"
                    disabled={working || !question.trim() || blocked.has(currentId)}
                  >
                    {working ? '建立中…' : '建立分支'}
                  </button>
                </form>
              )}
              {error && <p role="alert">{error}</p>}
              {connections('思路來源', current.parents)}
              {current.outsideSources > 0 && (
                <p className="thought-outside">
                  另有 {current.outsideSources} 個圖外來源，可進入對話查看。
                </p>
              )}
              {connections('延伸對話', current.children)}
              {siblings.length >= 2 && (
                <button
                  className="thought-compare"
                  onClick={() => setPicked(siblings.slice(0, 8).map((t) => t.node.id))}
                >
                  <GitMerge size={15} /> 比較 {Math.min(siblings.length, 8)} 條延伸
                </button>
              )}
            </aside>
          )}
        </div>
        <footer>
          <span aria-live="polite">
            {chosen.length ? `已選 ${chosen.length} / 8` : `${visible.length} 條思路`}
          </span>
          {chosen.length ? (
            <>
              <div className="thought-picked">
                {chosen.map(({ node }) => (
                  <button
                    key={node.id}
                    aria-label={'取消選取：' + node.title}
                    onClick={() => toggle(node.id)}
                  >
                    <span>{node.title}</span>
                    <X size={13} />
                  </button>
                ))}
              </div>
              <button onClick={() => setPicked([])}>清除</button>
            </>
          ) : (
            <small>勾選 2 至 8 條思路，確認原文後帶入新對話。</small>
          )}
          <button
            className="primary"
            disabled={chosen.length < 2}
            onClick={() => onMerge(chosen.map((t) => t.node))}
          >
            <GitMerge size={16} /> 匯流並繼續
          </button>
        </footer>
      </section>
    </div>
  );
}
