import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  ChartNoAxesCombined,
  FilePlus2,
  GitBranch,
  GitMerge,
  Lightbulb,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  Network,
  Plus,
  ScanLine,
  Search,
  SquarePen,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type { CanvasNode } from '@acc/domain';
import { thoughtGraph } from './thought-graph';
import type { ClientState } from './api';
import { NetworkToggle, NetworkOptionsRow, type NetworkOptions } from './Network';

export type ViewMode = 'chat' | 'canvas';
export function readMode(canvasId: string) {
  try {
    const data = JSON.parse(localStorage.getItem('synduck-view:' + canvasId) || 'null');
    if (data?.mode === 'chat' || data?.mode === 'canvas') {
      return {
        mode: data.mode as ViewMode,
        nodeId: typeof data.nodeId === 'string' ? (data.nodeId as string) : null,
      };
    }
  } catch {
    /* Ignore an unavailable or corrupt preference. */
  }
}
export const NEW_DRAFT = '$new';
const starters = [
  {
    icon: ChartNoAxesCombined,
    title: '比較方案',
    prompt:
      '我正在兩個方案之間做選擇。請從成本、風險和長期價值比較，並說明哪些條件會改變結論。兩個方案是',
  },
  {
    icon: ListChecks,
    title: '拆解任務',
    prompt: '幫我把這個目標拆成可並行的任務，標明依賴關係和第一步。我的目標是',
  },
  {
    icon: Lightbulb,
    title: '找出盲點',
    prompt: '請從不同立場檢查我的想法，指出最需要驗證的假設，以及一個低成本的驗證方法。我的想法是',
  },
];
export function StartChat(props: {
  prompt: string;
  onPrompt: (text: string) => void;
  onSend: () => void;
  onImport: () => void;
  network: NetworkOptions;
  saving: boolean;
}) {
  const editor = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="welcome-wrap">
      <div className="welcome">
        <img className="pond" src="/pond.svg" alt="" />
        <h1>想從哪裡開始？</h1>
        <form
          className="first-question"
          onSubmit={(e) => {
            e.preventDefault();
            if (!props.saving && props.prompt.trim()) props.onSend();
          }}
        >
          <textarea
            ref={editor}
            rows={2}
            readOnly={props.saving}
            maxLength={32000}
            aria-label="你的问题"
            placeholder="輸入問題，或寫下一個想法…"
            value={props.prompt}
            onChange={(e) => props.onPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key !== 'Enter' ||
                e.nativeEvent.isComposing ||
                e.nativeEvent.keyCode === 229 ||
                e.shiftKey ||
                e.metaKey ||
                e.ctrlKey ||
                e.altKey ||
                window.matchMedia('(pointer: coarse)').matches
              )
                return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
          />
          <NetworkOptionsRow {...props.network} />
          <div>
            <button
              type="button"
              className="attach"
              title="匯入參考"
              aria-label="匯入參考"
              onClick={props.onImport}
            >
              <Plus size={19} />
            </button>
            <NetworkToggle {...props.network} />
            <button
              className="primary"
              type="submit"
              aria-label="傳送"
              disabled={!props.prompt.trim() || props.saving}
            >
              {props.saving ? <LoaderCircle className="spin" size={17} /> : <ArrowUp size={20} />}
            </button>
          </div>
        </form>
        <div className="starters">
          {starters.map(({ icon: Icon, title, prompt }) => (
            <button
              key={title}
              disabled={props.saving}
              onClick={() => {
                props.onPrompt((props.prompt ? props.prompt.trimEnd() + '\n' : '') + prompt);
                editor.current?.focus();
              }}
            >
              <Icon size={15} />
              {title}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ChatShell(props: {
  state: ClientState;
  active: CanvasNode | null;
  expanded: boolean;
  onToggle: () => void;
  running: Set<string>;
  onOpen: (node: CanvasNode) => void;
  onNew: () => void;
  onMap: () => void;
  onNote: () => void;
  onImport: () => void;
  onTrash: () => void;
  onContext: () => void;
  selected: string[];
  onCanvas: () => void;
  children: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const topics = useMemo(() => {
    const thoughts = thoughtGraph(props.state);
    const recent = new Map<string, string>();
    for (const t of thoughts) {
      const stamp = t.node.created_at;
      if ((recent.get(t.topic) ?? '') < stamp) recent.set(t.topic, stamp);
    }
    return thoughts.sort(
      (a, b) =>
        recent.get(b.topic)!.localeCompare(recent.get(a.topic)!) ||
        a.topic.localeCompare(b.topic) ||
        a.depth - b.depth ||
        a.node.created_at.localeCompare(b.node.created_at),
    );
  }, [props.state]);
  const visible = topics.filter((t) =>
    (t.node.title + ' ' + (t.preview?.text ?? ''))
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const closeMobile = () => {
    if (props.expanded && window.matchMedia('(max-width: 800px)').matches) props.onToggle();
  };
  return (
    <main
      className="chat-shell"
      aria-label="對話工作區"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) closeMobile();
      }}
    >
      {props.expanded && (
        <>
          <button className="rail-scrim" aria-label="關閉對話列表" onClick={props.onToggle} />
          <aside className="chat-rail">
            <button
              className="chat-new"
              onClick={() => {
                props.onNew();
                closeMobile();
              }}
            >
              <SquarePen size={16} />
              新對話
              <Plus size={15} />
            </button>
            <label className="chat-search">
              <Search size={16} />
              <input
                placeholder="搜尋對話"
                aria-label="搜尋對話"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button aria-label="清除搜尋" onClick={() => setQuery('')}>
                  <X size={14} />
                </button>
              )}
            </label>
            <h2>最近對話</h2>
            <nav aria-label="对话列表">
              {visible.map((t) => {
                const Icon =
                  t.kind === 'merge' ? GitMerge : t.kind === 'branch' ? GitBranch : MessageSquare;
                return (
                  <button
                    key={t.node.id}
                    className={'history-' + t.kind}
                    aria-current={t.node.id === props.active?.id ? 'page' : undefined}
                    style={{ paddingLeft: 10 + Math.min(2, t.depth) * 13 }}
                    title={t.node.title}
                    onClick={() => {
                      props.onOpen(t.node);
                      closeMobile();
                    }}
                  >
                    <Icon size={15} />
                    <span>{t.node.title}</span>
                    {props.running.has(t.node.ref_id) && (
                      <LoaderCircle size={12} className="spin" aria-label="生成中" />
                    )}
                  </button>
                );
              })}
              {!visible.length && (
                <p>{query ? '沒有符合的對話' : '送出第一個問題後，對話會留在這裡。'}</p>
              )}
            </nav>
            <div className="rail-tools">
              <button
                onClick={() => {
                  closeMobile();
                  props.onMap();
                }}
              >
                <Network size={16} />
                瀏覽思路圖
                <ArrowUpRight size={14} />
              </button>
              <button
                onClick={() => {
                  closeMobile();
                  props.onNote();
                }}
              >
                <StickyNote size={16} />
                新增筆記
              </button>
              <button
                onClick={() => {
                  closeMobile();
                  props.onImport();
                }}
              >
                <FilePlus2 size={16} />
                匯入參考
              </button>
              <button
                onClick={() => {
                  closeMobile();
                  props.onTrash();
                }}
              >
                <Trash2 size={16} />
                回收桶
              </button>
            </div>
          </aside>
        </>
      )}
      <section className="chat-page">
        {(props.active || !!props.selected.length) && (
          <div className="chat-title">
            <h1>{props.active?.title ?? '新對話'}</h1>
            <button onClick={props.onContext} aria-label="上下文">
              <ScanLine size={16} />
              上下文{props.selected.length || ''}
            </button>
            {props.active && (
              <button onClick={props.onCanvas}>
                <GitBranch size={15} />
                在畫布查看
              </button>
            )}
          </div>
        )}
        {props.children}
      </section>
    </main>
  );
}
