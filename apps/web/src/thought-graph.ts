import type { GraphSnapshot, CanvasNode, Turn, ContentBlock } from '@acc/domain';

export type Thought = {
  node: CanvasNode;
  parents: string[];
  children: string[];
  depth: number;
  outsideSources: number;
  topic: string;
  kind: 'root' | 'branch' | 'merge';
  preview?: { label: string; text: string };
};

// Only provenance establishes a path. Semantic links and proximity never imply ancestry.
export function thoughtGraph(state: GraphSnapshot): Thought[] {
  const nodes = state.nodes.filter(
    (n) => n.ref_type === 'conversation' && n.visibility !== 'hidden',
  );
  const byConversation = new Map(nodes.map((n) => [n.ref_id, n.id]));
  const conversations = new Map(state.conversations.map((c) => [c.id, c]));
  const excerpts = new Map(state.excerpts.map((e) => [e.id, e]));
  const turns = new Map(state.turns.map((t) => [t.id, t]));
  const blocks = new Map(state.blocks.map((b) => [b.id, b]));
  const questions = new Map<string, { turn: Turn; block: ContentBlock }>();
  for (const block of state.blocks) {
    const turn = block.turn_id && turns.get(block.turn_id);
    if (!turn || turn.status !== 'complete' || !block.text_content?.trim()) continue;
    if (turn.actor !== 'human' && turn.actor !== 'system') continue;
    const prev = questions.get(turn.conversation_id);
    if (
      !prev ||
      turn.sequence < prev.turn.sequence ||
      (turn.id === prev.turn.id && block.ordinal < prev.block.ordinal)
    )
      questions.set(turn.conversation_id, { turn, block });
  }
  const thoughts = nodes.map((node): Thought => {
    const conversation = conversations.get(node.ref_id)!;
    const parents = new Set<string>();
    let outsideSources = 0;
    const fork = conversation.fork_origin;
    if (fork) {
      const parent = byConversation.get(fork.conversation_id);
      if (parent && parent !== node.id) parents.add(parent);
      else outsideSources++;
    }
    const origin = conversation.branch_origin_excerpt_id;
    const sources = origin ? (excerpts.get(origin)?.collection_source_ids ?? [origin]) : [];
    for (const id of sources) {
      const source = excerpts.get(id);
      const block = source && blocks.get(source.source_block_id);
      const turn = block?.turn_id && turns.get(block.turn_id);
      const parent = turn && byConversation.get(turn.conversation_id);
      if (parent && parent !== node.id) parents.add(parent);
      else outsideSources++;
    }
    const question = questions.get(node.ref_id);
    const quote = excerpts.get(sources[0])?.snapshot_text;
    let preview: Thought['preview'];
    if (question)
      preview = {
        label: question.turn.actor === 'system' ? 'AI 提問' : '你的提問',
        text: question.block.text_content!,
      };
    else if (fork)
      preview = {
        label: node.created_by === 'ai' ? 'AI 提問' : '分支草稿',
        text: fork.initial_prompt,
      };
    else if (quote && !outsideSources) preview = { label: '來源摘錄', text: quote };
    return {
      node,
      parents: [...parents],
      children: [],
      depth: 0,
      outsideSources,
      topic: node.id,
      kind: sources.length > 1 ? 'merge' : fork || origin ? 'branch' : 'root',
      preview,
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
  const queue = [id];
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i];
    if (path.has(key)) continue;
    path.add(key);
    queue.push(...(byId.get(key)?.parents ?? []));
  }
  return path;
}

export function matchingThoughts(thoughts: Thought[], topic: string, query: string) {
  const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
  const needle = normalize(query.trim());
  return thoughts.filter(
    (t) =>
      (!topic || t.topic === topic) &&
      (!needle ||
        normalize(t.node.title).includes(needle) ||
        (t.preview && normalize(t.preview.text).includes(needle))),
  );
}

// Lay out each connected family separately. Time runs left to right on desktop
// and top to bottom on a narrow screen. Filtering never fabricates a shortcut.
export function layoutThoughts(thoughts: Thought[], vertical: boolean) {
  const tileWidth = vertical ? 150 : 204;
  const tileHeight = 88;
  const step = vertical ? tileHeight + 36 : tileWidth + 54;
  const slot = vertical ? tileWidth + 14 : tileHeight + 24;
  const margin = vertical ? 14 : 26;
  const breadth = vertical ? tileWidth : tileHeight;
  const length = vertical ? tileHeight : tileWidth;
  const separation = vertical ? 40 : 0;
  const positions = new Map<string, { x: number; y: number }>();
  const edges: { from: string; to: string; path: string }[] = [];
  const point = (u: number, v: number) => (vertical ? { x: v, y: u } : { x: u, y: v });
  const xy = (u: number, v: number) => (vertical ? [v, u] : [u, v]).join(',');
  const families = new Map<string, Thought[]>();
  for (const t of thoughts) {
    if (!families.has(t.topic)) families.set(t.topic, []);
    families.get(t.topic)!.push(t);
  }
  let offset = margin;
  let end = 0;
  for (const family of families.values()) {
    const layers = new Map<number, Thought[]>();
    for (const t of family) {
      if (!layers.has(t.depth)) layers.set(t.depth, []);
      layers.get(t.depth)!.push(t);
    }
    const columns = [...layers.keys()].sort((a, b) => a - b).map((key) => layers.get(key)!);
    const count = Math.max(...columns.map((column) => column.length));
    const cells = new Map<string, { u: number; v: number }>();
    for (const [index, column] of columns.entries()) {
      // Keep siblings together even when their turns completed out of order.
      const ranks = new Map(
        column.map((t, i) => {
          const parents = t.parents.flatMap((id) => cells.get(id) ?? []);
          const rank = parents.length
            ? parents.reduce((sum, p) => sum + p.v, 0) / parents.length
            : i * slot;
          return [t, rank];
        }),
      );
      column.sort((a, b) => ranks.get(a)! - ranks.get(b)!);
      column.forEach((t, row) =>
        cells.set(t.node.id, {
          u: margin + index * step,
          v: ((count - column.length) / 2 + row) * slot + breadth / 2,
        }),
      );
    }
    const links = family.flatMap((t) =>
      t.parents.filter((id) => cells.has(id)).map((id) => ({ from: id, to: t.node.id })),
    );
    // A merge can point back across several levels. Reserve a lane around
    // intermediate cards so no line passes through an unrelated conversation.
    const skips = links.filter(({ from, to }) => cells.get(to)!.u - cells.get(from)!.u > step);
    const start = offset + (skips.length ? 12 + skips.length * 7 : 0);
    for (const [id, { u, v }] of cells) {
      positions.set(id, point(u, start + v - breadth / 2));
      end = Math.max(end, u + length);
    }
    let lane = offset;
    for (const { from, to } of links) {
      const a = cells.get(from)!;
      const b = cells.get(to)!;
      const left = a.u + length,
        right = b.u - 3;
      const first = start + a.v,
        last = start + b.v;
      const mid = (left + right) / 2;
      const direct = b.u - a.u <= step;
      const path = direct
        ? `M${xy(left, first)} C${xy(mid, first)} ${xy(mid, last)} ${xy(right, last)}`
        : `M${xy(left, first)} Q${xy(left + 14, first)} ${xy(left + 14, first - 14)} L${xy(left + 14, lane + 10)} Q${xy(left + 14, lane)} ${xy(left + 24, lane)} L${xy(right - 24, lane)} Q${xy(right - 14, lane)} ${xy(right - 14, lane + 10)} L${xy(right - 14, last - 14)} Q${xy(right - 14, last)} ${xy(right, last)}`;
      edges.push({ from, to, path });
      if (!direct) lane += 7;
    }
    offset = start + count * slot + separation;
  }
  const size = point(
    end + margin,
    thoughts.length ? offset + breadth - slot + margin - separation : margin,
  );
  return { positions, edges, tileWidth, tileHeight, width: size.x, height: size.y };
}
