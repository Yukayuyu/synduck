import { useMemo, useRef, useState } from 'react';
import { DEFAULT_BUDGET, type CanvasNode } from '@acc/domain';
import { streamAnswer, type ClientState } from './api';
import { networkIndex, type ActiveNetwork, type Directions } from './Network';

export function useNetwork(
  canvasId: string,
  state: ClientState | null,
  refresh: () => Promise<ClientState>,
  fail: (error: unknown) => void,
) {
  const rounds = useMemo(() => networkIndex(state), [state]);
  const [run, setRun] = useState<ActiveNetwork>();
  const controller = useRef<AbortController | null>(null);
  const [counts, setCounts] = useState<Record<string, Directions | undefined>>({});
  const options = (id: string, locked: boolean) => ({
    count: counts[id],
    disabled: !!run || locked,
    onChange: (count?: Directions) => {
      setCounts(count ? { [id]: count } : {});
    },
  });
  async function start(input: {
    node: CanvasNode;
    prompt: string;
    count: Directions;
    selected: string[];
    budget: number;
    accepted: () => void;
    completed: (node: CanvasNode, group: string[]) => void;
  }) {
    if (controller.current || !input.prompt.trim()) return;
    const id = crypto.randomUUID();
    const ctrl = new AbortController();
    controller.current = ctrl;
    const members = [input.node.ref_id];
    const group = [input.node.id];
    const progress: ActiveNetwork = {
      id,
      members,
      count: input.count,
      stage: 'planning',
      completed: 0,
    };
    setRun({ ...progress });
    let destination: string | undefined;
    try {
      await streamAnswer(
        '/network',
        {
          request_id: id,
          conversation_id: input.node.ref_id,
          prompt: input.prompt,
          count: input.count,
          selected_node_ids: input.selected,
          budget: { ...DEFAULT_BUDGET, target_context_tokens: input.budget },
        },
        () => {},
        {
          canvasId,
          signal: ctrl.signal,
          onNetworkEvent(event) {
            if (event.type === 'planning') {
              input.accepted();
              setCounts({});
            } else if (event.type === 'branches') {
              progress.stage = 'branch';
              group.push(...event.branches.map((b) => b.node_id));
              members.push(...event.branches.map((b) => b.conversation_id));
            } else if (event.type === 'branch') {
              if (event.status !== 'complete') return;
              progress.completed++;
            } else if (event.type === 'synthesis') {
              progress.stage = 'synthesis';
              members.push(event.conversation_id);
              group.push(event.node_id);
            } else if (event.type === 'complete') {
              destination = event.node_id;
              return;
            } else return;
            setRun({ ...progress, members: [...members] });
            void refresh().catch(fail);
          },
        },
      );
    } catch (error) {
      fail(ctrl.signal.aborted ? new Error('已停止網狀思考，完成的分支已保留。') : error);
    } finally {
      try {
        const fresh = await refresh();
        const target = fresh.nodes.find((n) => n.id === destination && n.visibility !== 'hidden');
        if (target && !ctrl.signal.aborted) input.completed(target, group);
      } catch (error) {
        fail(error);
      } finally {
        controller.current = null;
        setRun(undefined);
      }
    }
  }
  return { rounds, run, options, start, cancel: () => controller.current?.abort() };
}
