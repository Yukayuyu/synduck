import { collectionSources, type GraphSnapshot, type CanvasNode } from '@acc/domain';

export type Thought = {
  node: CanvasNode;
  parents: string[];
  children: string[];
  depth: number;
  outsideSources: number;
  topic: string;
  kind: 'root' | 'branch' | 'merge';
};

// Only provenance establishes a path. Semantic links and proximity never imply ancestry.
export function thoughtGraph(state: GraphSnapshot): Thought[] {
  const nodes = state.nodes.filter(
    (n) => n.ref_type === 'conversation' && n.visibility !== 'hidden',
  );
  const byConversation = new Map(nodes.map((n) => [n.ref_id, n.id]));
  const thoughts = nodes.map((node): Thought => {
    const conversation = state.conversations.find((c) => c.id === node.ref_id)!;
    const parents = new Set<string>();
    let outsideSources = 0;
    const fork =
      conversation.fork_origin && byConversation.get(conversation.fork_origin.conversation_id);
    if (fork) parents.add(fork);
    else if (conversation.fork_origin) outsideSources++;
    const origin = state.excerpts.find((e) => e.id === conversation.branch_origin_excerpt_id);
    if (origin)
      for (const source of collectionSources(state, origin)) {
        const block = state.blocks.find((b) => b.id === source.source_block_id);
        const turn = state.turns.find((t) => t.id === block?.turn_id);
        const parent = turn && byConversation.get(turn.conversation_id);
        if (parent && parent !== node.id) parents.add(parent);
        else outsideSources++;
      }
    return {
      node,
      parents: [...parents],
      children: [],
      depth: 0,
      outsideSources,
      topic: node.id,
      kind:
        origin && collectionSources(state, origin).length > 1
          ? 'merge'
          : conversation.fork_origin || origin
            ? 'branch'
            : 'root',
    };
  });
  const byId = new Map(thoughts.map((t) => [t.node.id, t]));
  for (const thought of thoughts)
    for (const parent of thought.parents) byId.get(parent)?.children.push(thought.node.id);
  const pending = new Map(thoughts.map((t) => [t.node.id, t.parents.length]));
  const queue = thoughts.filter((t) => !t.parents.length);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    for (const id of current.children) {
      const child = byId.get(id)!;
      child.depth = Math.max(child.depth, current.depth + 1);
      pending.set(id, pending.get(id)! - 1);
      if (!pending.get(id)) queue.push(child);
    }
  }
  // Stable connected families: groups explain actual origins, not guessed semantics.
  const visited = new Set<string>();
  for (const start of [...thoughts.filter((t) => !t.parents.length), ...thoughts]) {
    if (visited.has(start.node.id)) continue;
    const family = [start];
    visited.add(start.node.id);
    for (let i = 0; i < family.length; i++) {
      const current = family[i];
      current.topic = start.node.id;
      for (const id of [...current.parents, ...current.children]) {
        if (visited.has(id)) continue;
        visited.add(id);
        family.push(byId.get(id)!);
      }
    }
  }
  return thoughts;
}

export function thoughtPath(thoughts: Thought[], id: string): Set<string> {
  const path = new Set<string>();
  const byId = new Map(thoughts.map((t) => [t.node.id, t]));
  const visit = (key: string) => {
    if (path.has(key)) return;
    path.add(key);
    for (const parent of byId.get(key)?.parents ?? []) visit(parent);
  };
  visit(id);
  return path;
}
