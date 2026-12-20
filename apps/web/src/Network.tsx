import { networkStep, type CanvasNode, type Turn } from '@acc/domain';
import {
  Check,
  CircleAlert,
  GitMerge,
  GitFork,
  LoaderCircle,
  Waypoints,
  Square,
  MessagesSquare,
} from 'lucide-react';
import type { ClientState } from './api';

export type Directions = 2 | 3;
export interface NetworkOptions {
  count?: Directions;
  disabled: boolean;
  onChange: (count?: Directions) => void;
}
export function NetworkToggle({ count, disabled, onChange }: NetworkOptions) {
  return (
    <button
      type="button"
      className="net-toggle"
      aria-label="網狀思考"
      aria-pressed={!!count}
      title={
        disabled ? '請先完成目前的任務、分支草稿或上下文預覽' : '自動拆題、分支作答，最後整合結果'
      }
      disabled={!count && disabled}
      onClick={() => onChange(count ? undefined : 2)}
    >
      <Waypoints size={16} />
      網狀思考
    </button>
  );
}

export function NetworkOptionsRow({ count, onChange }: NetworkOptions) {
  if (!count) return null;
  return (
    <div className="net-options">
      <label>
        自動拆成
        <select
          aria-label="思考方向數"
          value={count}
          onChange={(event) => onChange(event.target.value === '3' ? 3 : 2)}
        >
          <option value={2}>2 個方向</option>
          <option value={3}>3 個方向</option>
        </select>
      </label>
      <span>分別回答再綜合 · 最多 {count + 2} 次模型呼叫</span>
    </div>
  );
}

export interface ActiveNetwork {
  id: string;
  members: string[];
  stage: 'planning' | 'branch' | 'synthesis';
  completed: number;
  count: Directions;
}

export function NetworkProgress({ run, cancel }: { run: ActiveNetwork; cancel: () => void }) {
  return (
    <div className="net-progress" role="status">
      <LoaderCircle className="spin" size={15} />
      {run.stage === 'planning'
        ? '正在拆題'
        : run.stage === 'branch'
          ? '分支作答中 · 已完成 ' + run.completed + ' / ' + run.count
          : '正在綜合各分支'}
      <button type="button" onClick={cancel}>
        <Square size={12} fill="currentColor" />
        停止網狀思考
      </button>
    </div>
  );
}

type Step = { node: CanvasNode; turn: Turn; stage: ActiveNetwork['stage']; title: string };
export function networkIndex(state: ClientState | null) {
  const rounds = new Map<string, Step[]>();
  if (!state) return rounds;
  const visible = new Map(
    state.nodes
      .filter((n) => n.ref_type === 'conversation' && n.visibility !== 'hidden')
      .map((n) => [n.ref_id, n]),
  );
  for (const turn of state.turns) {
    const step = networkStep(turn.input_context_set_id);
    const node = visible.get(turn.conversation_id);
    if (!step || !node || turn.actor !== 'assistant') continue;
    const steps = rounds.get(step.request_id) ?? [];
    steps.push({ node, turn, stage: step.stage, title: node.title });
    rounds.set(step.request_id, steps);
  }
  for (const steps of rounds.values()) {
    const plan = steps.find((s) => s.stage === 'planning');
    if (!plan) continue;
    const question = state.turns.find(
      (t) =>
        t.conversation_id === plan.turn.conversation_id &&
        t.sequence === plan.turn.sequence - 1 &&
        t.actor === 'human',
    );
    const prompt = question && state.blocks.find((b) => b.turn_id === question.id)?.text_content;
    if (prompt) plan.title = prompt;
  }
  return rounds;
}

export function NetworkPath({
  steps,
  current,
  onOpen,
}: {
  steps?: Step[];
  current: string;
  onOpen: (node: CanvasNode) => void;
}) {
  if (!steps?.length || steps.length < 2) return null;
  const plan = steps.find((s) => s.stage === 'planning');
  const synthesis = steps.find((s) => s.stage === 'synthesis');
  const render = ({ node, turn, stage, title }: Step) => {
    const Icon = stage === 'planning' ? MessagesSquare : stage === 'branch' ? GitFork : GitMerge;
    const Status =
      turn.status === 'complete' ? Check : turn.status === 'streaming' ? LoaderCircle : CircleAlert;
    return (
      <button
        key={turn.id}
        type="button"
        title={title}
        aria-current={node.id === current ? 'step' : undefined}
        disabled={node.id === current}
        className={'net-' + stage}
        onClick={() => onOpen(node)}
      >
        <Icon size={14} />
        <span>{stage === 'synthesis' ? '綜合回答' : title}</span>
        <Status
          size={12}
          aria-label={
            turn.status === 'complete'
              ? '已完成'
              : turn.status === 'streaming'
                ? '進行中'
                : '未完成'
          }
          className={turn.status === 'streaming' ? 'spin' : ''}
        />
      </button>
    );
  };
  return (
    <nav className="net-path" aria-label="網狀思考路徑">
      {plan && render(plan)}
      <div>{steps.filter((s) => s.stage === 'branch').map(render)}</div>
      {synthesis && render(synthesis)}
    </nav>
  );
}
