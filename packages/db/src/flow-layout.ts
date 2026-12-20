import { DomainError, type CanvasNode, type GraphSnapshot } from '@acc/domain';

type Board = Pick<GraphSnapshot, 'nodes' | 'excerpts'>;
type Card = Pick<CanvasNode, 'type' | 'width' | 'height' | 'x' | 'y'>;

export const cardSize = {
  conversation: { width: 420, height: 650 },
  excerpt: { width: 280, height: 420 },
};
const clearance = 60;
const verticalGap = 80;
const widthOf = (card: Card) => Math.max(card.width, 360);
const heightOf = (card: Card) => {
  if (card.type === 'conversation') return Math.max(card.height, cardSize.conversation.height);
  // Leave room for the 54px header and the open, scrollable excerpt panel.
  if (card.type === 'excerpt') return Math.max(card.height, 500);
  return card.height;
};

function invalidPosition() {
  return new DomainError('invalid_position', '此位置無法放置新卡片，請移到畫布其他位置。');
}

// An excerpt grouped under a visible collection has no separate card on the board.
export function visibleCards({ nodes, excerpts }: Board) {
  const visible = nodes.filter((node) => node.visibility !== 'hidden');
  const anchors = new Set(visible.filter((n) => n.ref_type === 'excerpt').map((n) => n.ref_id));
  const grouped = new Set<string>();
  for (const excerpt of excerpts) {
    if (!anchors.has(excerpt.id)) continue;
    for (const id of excerpt.collection_source_ids ?? []) {
      if (id !== excerpt.id) grouped.add(id);
    }
  }
  return visible.filter((n) => n.ref_type !== 'excerpt' || !grouped.has(n.ref_id));
}

function obstacles(cards: CanvasNode[], x: number, width: number) {
  return cards
    .filter((n) => n.x < x + width + clearance && x < n.x + widthOf(n) + clearance)
    .sort((a, b) => a.y - b.y);
}

// Preserve the requested position when possible. Restoration and explicit drops
// only move down, and never change already-visible cards.
export function vacantPosition(cards: CanvasNode[], card: Card) {
  let { y } = card;
  for (const other of obstacles(cards, card.x, widthOf(card))) {
    if (y + heightOf(card) + clearance <= other.y) break;
    const bottom = other.y + heightOf(other);
    if (y >= bottom + clearance) continue;
    const next = bottom + verticalGap;
    if (!Number.isFinite(next) || next <= y) throw invalidPosition();
    y = next;
  }
  return { x: card.x, y };
}

// The unselected excerpt is a short pill. Align its centre with the conversation
// centres while still reserving room for its expanded reading panel.
const centre = (card: CanvasNode) =>
  card.y + (card.ref_type === 'excerpt' || card.collapsed ? 32 : card.height / 2);

// Reserve a whole sibling column at once. A single obstacle should not shuffle
// siblings out of order or cause successive children to drift down the canvas.
export function planColumn(
  board: Board,
  sources: CanvasNode[],
  kind: 'conversation' | 'excerpt',
  count = 1,
) {
  const right = Math.max(...sources.map((n) => n.x + widthOf(n)));
  const x = right + (kind === 'conversation' && sources[0].ref_type === 'conversation' ? 180 : 100);
  const centres = sources.map(centre);
  const middle = (Math.min(...centres) + Math.max(...centres)) / 2;
  const card = { ...cardSize[kind], type: kind, x, y: 0 };
  const stride = heightOf(card) + 90;
  const height = heightOf(card) + (count - 1) * stride;
  const preferred = middle - (kind === 'conversation' ? height / 2 : 32);

  // Each obstacle rules out an interval of possible top coordinates. Find the
  // nearest available gap above or below the preferred origin in one sweep.
  const occupied = obstacles(visibleCards(board), x, widthOf(card));
  let floor = -Infinity;
  let best = Infinity;
  for (const node of occupied) {
    const ceiling = node.y - height - verticalGap;
    if (floor <= ceiling) {
      const candidate = Math.min(ceiling, Math.max(floor, preferred));
      if (Math.abs(candidate - preferred) <= Math.abs(best - preferred)) best = candidate;
    }
    floor = Math.max(floor, node.y + heightOf(node) + verticalGap);
  }
  const last = Math.max(floor, preferred);
  const top = Math.abs(last - preferred) <= Math.abs(best - preferred) ? last : best;
  if (!Number.isFinite(x) || !Number.isFinite(top) || x <= right) throw invalidPosition();
  return Array.from({ length: count }, (_, i) => ({ x, y: top + i * stride }));
}
