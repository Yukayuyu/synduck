import { useCallback, useEffect, useRef, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import {
  Plus,
  LayoutGrid,
  PanelLeft,
  Network,
  MessageSquare,
  X,
  GitBranch,
  ScanLine,
  CircleHelp,
  FolderArchive,
  LoaderCircle,
  MousePointer2,
  Hand,
  Trash2,
  RotateCcw,
  Palette,
  MoreHorizontal,
  FilePlus2,
  StickyNote,
} from 'lucide-react';
import {
  DEFAULT_BUDGET,
  sourceNodeForTurn,
  type CanvasNode,
  type ContextPackage,
  excerptMemo,
  type Excerpt,
  type Conversation,
  UNTITLED_CONVERSATION,
  noteBlock,
  noteMetadata,
} from '@acc/domain';
import { ChatShell, StartChat, readMode, NEW_DRAFT, type ViewMode } from './Chat';
import type { ThreadPosition } from './useThreadPosition';
import { useNetwork } from './useNetwork';
import type { Directions } from './Network';
import { ReferenceDialog } from './ReferenceDialog';
import { NoteDialog } from './NoteDialog';
import { ExcerptMemoDialog } from './ExcerptMemoDialog';
import { AppendExcerptDialog } from './AppendExcerptDialog';
import { BrainstormDialog } from './BrainstormDialog';
import { ThoughtMap } from './ThoughtMap';
import { MergeDialog } from './MergeDialog';
import { useApi, ApiError, streamAnswer, type ClientState } from './api';
import { ContextMenu } from './ContextMenu';
import { Canvas } from './Canvas';
import { Inspector } from './Inspector';
import { Focus, type SelectedText, type SourceHighlight, type ForkDraft } from './Focus';
import { ProjectDialog } from './ProjectDialog';
import { ModelDialog } from './ModelDialog';
import { LocalDialog } from './LocalDialog';
import { LocalControl } from './LocalControl';
import { ConnectionsControl, ConnectionsDialog } from './Connections';
import { UpdateControl } from './UpdateControl';
import { TraceDialog } from './TaskTrace';
import { TrashDialog } from './TrashDialog';
import './styles.css';
import './canvas-first.css';
import './canvas-themes.css';
import './thought-islands.css';
import { AppearanceDialog, appearanceKey, readAppearance } from './AppearanceDialog';
import { readDrafts, writeDrafts, type CanvasSession } from './canvas-session';

interface GenerationJob {
  prompt: string;
  text: string;
  retryTurnId: string | null;
  contextSetId: string | null;
  turnId?: string;
  controller: AbortController;
}
interface RequestError {
  message: string;
  contextSetId: string | null;
}
export default function App({ canvas }: { canvas: CanvasSession }) {
  const api = useApi();

  const [appearance, setAppearance] = useState(readAppearance);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [workspaceMenu, setWorkspaceMenu] = useState<{ x: number; y: number } | null>(null);
  const closeWorkspaceMenu = useCallback(() => setWorkspaceMenu(null), []);
  useEffect(() => {
    try {
      localStorage.setItem(appearanceKey, appearance);
    } catch {
      /* Appearance still works for this tab. */
    }
  }, [appearance]);
  const [state, setState] = useState<ClientState | null>(null);
  const [error, setError] = useState('');
  const fail = useCallback(
    (error: unknown) => setError(error instanceof Error ? error.message : '操作失败'),
    [],
  );
  const refreshSequence = useRef(0);
  const appliedRefresh = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    const s = await api<ClientState>('/state');
    if (sequence >= appliedRefresh.current) {
      appliedRefresh.current = sequence;
      setState(s);
    }
    return s;
  }, [api]);
  const [savedMode] = useState(() => readMode(canvas.id));
  const [mode, setMode] = useState<ViewMode | undefined>(savedMode?.mode);
  const [rail, setRail] = useState(() => !window.matchMedia('(max-width: 800px)').matches);
  const [saving, setSaving] = useState(false);
  const creating = useRef(false);
  const positions = useRef(new Map<string, ThreadPosition>());
  const network = useNetwork(canvas.id, state, refresh, fail);
  const [activeId, setActiveId] = useState<string | null>(
    canvas.initialView
      ? canvas.initialView.activeId
      : savedMode?.mode === 'chat'
        ? savedMode.nodeId
        : null,
  );
  const view = mode ?? (state?.nodes.some((n) => n.visibility !== 'hidden') ? 'canvas' : 'chat');
  useEffect(() => {
    if (!state) return;
    if (!mode) setMode(view);
    if (activeId && !state.nodes.some((n) => n.id === activeId && n.visibility !== 'hidden'))
      setActiveId(null);
    try {
      localStorage.setItem(
        'synduck-view:' + canvas.id,
        JSON.stringify({ mode: view, nodeId: activeId }),
      );
    } catch {
      /* The tab can still switch views without browser storage. */
    }
  }, [mode, state, view, canvas.id, activeId]);
  const [selected, setSelected] = useState<string[]>(canvas.initialView?.selected ?? []);
  const [initialDrafts] = useState(() => readDrafts(canvas.id));
  const [prompts, setPrompts] = useState<Record<string, string>>(initialDrafts.prompts);
  const [forkDrafts, setForkDrafts] = useState<Record<string, ForkDraft[]>>(
    initialDrafts.forkDrafts,
  );
  const [preparingForks, setPreparingForks] = useState<string[]>([]);
  const preparingRef = useRef(new Set<string>());
  const [memoDialog, setMemoDialog] = useState<Excerpt | null>(null);
  const [appendSelection, setAppendSelection] = useState<SelectedText | null>(null);
  const [budget, setBudget] = useState(canvas.initialView?.budget ?? 6000);
  const [preview, setPreview] = useState<ContextPackage | null>(null);
  const [inspected, setInspected] = useState<{ pkg: ContextPackage; historical: boolean } | null>(
    null,
  );
  const [jobs, setJobs] = useState<Record<string, GenerationJob>>({});
  const jobsRef = useRef<Record<string, GenerationJob>>({});
  const [requestErrors, setRequestErrors] = useState<Record<string, RequestError>>({});
  const streamingTurns = state?.turns.filter((turn) => turn.status === 'streaming') || [];
  const streamingConversations = new Set(streamingTurns.map((turn) => turn.conversation_id));
  const streamingTurnIds = new Set(streamingTurns.map((turn) => turn.id));
  const runningConversations = new Set([
    ...Object.keys(jobs),
    ...streamingConversations,
    ...(network.run?.members ?? []),
  ]);
  const busy = saving || runningConversations.size > 0 || preparingForks.length > 0;
  const [referenceDialog, setReferenceDialog] = useState(false);
  const [referencePosition, setReferencePosition] = useState<{ x: number; y: number }>();
  const dirty =
    referenceDialog ||
    Object.values(prompts).some((text) => text.trim()) ||
    Object.values(forkDrafts).some((drafts) => drafts.length > 0);
  const lastSavedDrafts = useRef(JSON.stringify(initialDrafts));
  useEffect(() => {
    const next = JSON.stringify({ prompts, forkDrafts });
    if (next === lastSavedDrafts.current) return;
    try {
      writeDrafts(canvas.id, prompts, forkDrafts);
      lastSavedDrafts.current = next;
    } catch {
      setError('草稿暂未保存到浏览器，请保留此页面并备份未发送的文字。');
    }
  }, [canvas.id, prompts, forkDrafts]);
  useEffect(() => {
    canvas.onRuntime(canvas.id, { busy, dirty });
  }, [canvas.id, canvas.onRuntime, busy, dirty]);
  useEffect(() => {
    canvas.onView(canvas.id, { activeId, selected, budget, viewport: localViewport.current });
  }, [canvas.id, canvas.onView, activeId, selected, budget]);
  const remoteGeneration = streamingTurns.some((turn) => !jobs[turn.conversation_id]);
  const conversationBusy = (id: string) => !!jobsRef.current[id] || runningConversations.has(id);
  const draftFor = (id: string) =>
    prompts[id] ??
    (state?.turns.some((t) => t.conversation_id === id)
      ? ''
      : (state?.conversations.find((c) => c.id === id)?.fork_origin?.initial_prompt ?? ''));
  const nodeBusy = (node: CanvasNode) =>
    node.ref_type === 'conversation'
      ? conversationBusy(node.ref_id)
      : node.ref_type === 'turn' && streamingTurnIds.has(node.ref_id);
  const updateJob = (id: string, job?: GenerationJob) => {
    const next = { ...jobsRef.current };
    if (job) next[id] = job;
    else delete next[id];
    jobsRef.current = next;
    setJobs(next);
  };
  const [locate, setLocate] = useState<{ id: string; tick: number } | null>(null);
  const [highlight, setHighlight] = useState<SourceHighlight | null>(null);
  const [help, setHelp] = useState(false);
  const [projectDialog, setProjectDialog] = useState(false);
  const [modelDialog, setModelDialog] = useState(false);
  const [localDialog, setLocalDialog] = useState(false);
  const [connectionsDialog, setConnectionsDialog] = useState(false);
  const [traceId, setTraceId] = useState('');
  const [traceEpoch, setTraceEpoch] = useState(0);
  const [traceCount, setTraceCount] = useState(0);
  const [panel, setPanel] = useState<'conversations' | 'context' | null>(null);
  const [tool, setTool] = useState<'select' | 'hand'>('select');
  const [canvasEpoch, setCanvasEpoch] = useState(0);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashTarget, setTrashTarget] = useState<{
    id: string;
    highlight?: SourceHighlight;
  } | null>(null);
  const [renameTarget, setRenameTarget] = useState<CanvasNode | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [pendingDelete, setPendingDelete] = useState<CanvasNode | null>(null);
  const [cardActionBusy, setCardActionBusy] = useState(false);
  const [summarizing, setSummarizing] = useState<string | null>(null);
  const [noteDialog, setNoteDialog] = useState<{
    position?: { x: number; y: number };
    edit?: CanvasNode;
  } | null>(null);
  const [thoughtMapOpen, setThoughtMapOpen] = useState(false);
  const [mergeNodes, setMergeNodes] = useState<CanvasNode[] | null>(null);
  const [brainstormNode, setBrainstormNode] = useState<CanvasNode | null>(null);
  const [reveal, setReveal] = useState<{ ids: string[]; tick: number } | null>(null);
  const [lastDeleted, setLastDeleted] = useState<{
    id: string;
    title: string;
    prompt: string;
    selected: boolean;
    forks: ForkDraft[];
  } | null>(null);
  const viewportTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingViewport = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const localViewport = useRef(canvas.initialView?.viewport);
  useEffect(
    () => () => {
      if (viewportTimer.current) clearTimeout(viewportTimer.current);
      if (pendingViewport.current)
        void api('/workspace', { viewport: pendingViewport.current }, 'PATCH').catch(() => {});
    },
    [api],
  );
  useEffect(() => {
    if (canvas.visible) return;
    if (viewportTimer.current) clearTimeout(viewportTimer.current);
    if (pendingViewport.current) {
      void api('/workspace', { viewport: pendingViewport.current }, 'PATCH').catch(fail);
      pendingViewport.current = null;
    }
    setPanel(null);
    setThoughtMapOpen(false);
    setMergeNodes(null);
    setModelDialog(false);
    setLocalDialog(false);
    setProjectDialog(false);
    setWorkspaceMenu(null);
    setAppearanceOpen(false);
    setHelp(false);
    setReferenceDialog(false);
    setRenameTarget(null);
    setPendingDelete(null);
    setTrashOpen(false);
    setTraceId('');
  }, [canvas.visible]);
  const compileVersion = useRef(0);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    if (!canvas.visible) return;
    setAppearance(readAppearance());
    void refresh().catch((e) => setError(e.message));
  }, [refresh, canvas.visible]);
  useEffect(() => {
    if (!remoteGeneration) return;
    const timer = setInterval(() => {
      void refresh().catch((e) => setError(e.message));
    }, 1500);
    return () => clearInterval(timer);
  }, [remoteGeneration, refresh]);
  const invalidate = useCallback(() => {
    compileVersion.current++;
    setPreview(null);
    setInspected((prev) => (prev?.historical ? prev : null));
  }, []);
  const active = state?.nodes.find((n) => n.id === activeId) || null;
  const conversationId = active?.ref_type === 'conversation' ? active.ref_id : '';
  const prompt = draftFor(conversationId);
  const open = useCallback(
    (n: CanvasNode) => {
      if (n.ref_type !== 'conversation') setMode('canvas');
      if (n.collapsed)
        void api('/nodes/' + encodeURIComponent(n.id), { collapsed: false }, 'PATCH')
          .then(refresh)
          .catch(fail);
      setPanel(null);
      setActiveId(n.id);
      setHighlight(null);
      invalidate();
    },
    [invalidate, refresh, fail],
  );
  const moveTo = useCallback((id: string) => {
    setReveal(null);
    setLocate({ id, tick: Date.now() });
  }, []);
  const openOnCanvas = useCallback(
    (node: CanvasNode) => {
      open(node);
      moveTo(node.id);
    },
    [open, moveTo],
  );
  const select = useCallback(
    (id: string) => {
      setSelected((ids) => (ids.includes(id) ? ids.filter((n) => n !== id) : [...ids, id]));
      invalidate();
    },
    [invalidate],
  );
  const control = useCallback(
    (nodeId: string, action: 'pin' | 'unpin' | 'exclude' | 'restore') => {
      void api('/context-control', { node_id: nodeId, action })
        .then(() => {
          if (action === 'exclude') setSelected((ids) => ids.filter((id) => id !== nodeId));
          invalidate();
          return refresh();
        })
        .catch(fail);
    },
    [refresh, invalidate, fail],
  );
  const create = async (position?: { x: number; y: number }) => {
    try {
      const result = await api<{ node: CanvasNode }>('/conversations', {
        title: UNTITLED_CONVERSATION,
        position,
      });
      await refresh();
      open(result.node);
      moveTo(result.node.id);
    } catch (e) {
      fail(e);
    }
  };
  const deleteCard = async (node: CanvasNode) => {
    if (cardActionBusy || nodeBusy(node)) return;
    setCardActionBusy(true);
    try {
      await api('/nodes/' + encodeURIComponent(node.id), {}, 'DELETE');
      setLastDeleted({
        id: node.id,
        title: node.title,
        prompt: draftFor(node.ref_id),
        selected: selected.includes(node.id),
        forks: forkDrafts[node.ref_id] ?? [],
      });
      setPrompts((previous) => ({ ...previous, [node.ref_id]: '' }));
      setForkDrafts((previous) => ({ ...previous, [node.ref_id]: [] }));
      setSelected((previous) => previous.filter((id) => id !== node.id));
      setActiveId((previous) => (previous === node.id ? null : previous));
      setPendingDelete(null);
      invalidate();
      await refresh();
    } catch (error) {
      fail(error);
    } finally {
      setCardActionBusy(false);
    }
  };
  const requestDelete = (node: CanvasNode) => {
    if (draftFor(node.ref_id).length || forkDrafts[node.ref_id]?.length) setPendingDelete(node);
    else void deleteCard(node);
  };
  const keepCard = () => {
    if (cardActionBusy) return;
    const input = pendingDelete ? document.getElementById('prompt-' + pendingDelete.id) : null;
    setPendingDelete(null);
    if (input instanceof HTMLTextAreaElement) input.focus({ preventScroll: true });
  };
  const restoreCard = async (id: string) => {
    if (cardActionBusy) return;
    setCardActionBusy(true);
    try {
      const { node } = await api<{ node: CanvasNode }>(
        '/nodes/' + encodeURIComponent(id) + '/restore',
        {},
      );
      if (lastDeleted?.id === id) {
        setPrompts((previous) => ({ ...previous, [node.ref_id]: lastDeleted.prompt }));
        setForkDrafts((previous) => ({ ...previous, [node.ref_id]: lastDeleted.forks }));
        if (lastDeleted.selected) setSelected((previous) => [...new Set([...previous, id])]);
        setLastDeleted(null);
      }
      await refresh();
      openOnCanvas(node);
      setTrashOpen(false);
    } catch (error) {
      fail(error);
    } finally {
      setCardActionBusy(false);
    }
  };
  const excerpt = async (selection: SelectedText, branch: boolean) => {
    try {
      const result = await api<{ node: CanvasNode; branch: { node: CanvasNode } | null }>(
        '/excerpts',
        {
          source_block_id: selection.block.id,
          source_content_hash: selection.block.content_hash,
          selector: selection.selector,
          branch,
        },
      );
      await refresh();
      const target = result.branch?.node || result.node;
      open(target);
      moveTo(target.id);
      window.getSelection()?.removeAllRanges();
    } catch (e) {
      fail(e);
    }
  };
  const branch = async (e: Excerpt) => {
    try {
      const result = await api<{ node: CanvasNode }>('/branches', { excerpt_id: e.id });
      await refresh();
      open(result.node);
      moveTo(result.node.id);
    } catch (e) {
      fail(e);
    }
  };
  const appendExcerpt = async (target: Excerpt) => {
    if (!appendSelection) return;
    await api('/excerpts/' + encodeURIComponent(target.id) + '/sources', {
      source_block_id: appendSelection.block.id,
      source_content_hash: appendSelection.block.content_hash,
      selector: appendSelection.selector,
    });
    invalidate();
    await refresh();
    window.getSelection()?.removeAllRanges();
    setAppendSelection(null);
    const targetNode = state?.nodes.find((n) => n.ref_type === 'excerpt' && n.ref_id === target.id);
    if (targetNode) openOnCanvas(targetNode);
  };
  const removeSource = async (excerptId: string, sourceId: string) => {
    try {
      await api(
        '/excerpts/' + encodeURIComponent(excerptId) + '/sources/' + encodeURIComponent(sourceId),
        {},
        'DELETE',
      );
      invalidate();
      await refresh();
    } catch (error) {
      fail(error);
    }
  };
  const source = (e: Excerpt) => {
    if (e.external_origin) {
      canvas.onSourceJump(e.external_origin);
      return;
    }
    if (!state) return;
    const b = state.blocks.find((b) => b.id === e.source_block_id);
    const t = state.turns.find((t) => t.id === b?.turn_id);
    const n = sourceNodeForTurn(state.nodes, t, state.turns);
    if (n) {
      if (n.visibility === 'hidden') {
        setTrashTarget({
          id: n.id,
          highlight: {
            blockId: e.source_block_id,
            start: e.selector.start_char,
            end: e.selector.end_char,
          },
        });
        setTrashOpen(true);
        return;
      }
      open(n);
      setHighlight({
        blockId: e.source_block_id,
        start: e.selector.start_char,
        end: e.selector.end_char,
      });
      moveTo(n.id);
    }
  };
  const handledNavigation = useRef('');
  useEffect(() => {
    const navigation = canvas.navigation;
    if (!navigation || !canvas.visible || handledNavigation.current === navigation.token) return;
    handledNavigation.current = navigation.token;
    let alive = true;
    void api<ClientState>('/state')
      .then((fresh) => {
        if (!alive) return;
        setState(fresh);
        if (navigation.nodeId) {
          const node = fresh.nodes.find(
            (n) => n.id === navigation.nodeId && n.visibility !== 'hidden',
          );
          if (!node) throw new Error('引用节点已变化，请从画布中重新查找。');
          open(node);
          moveTo(node.id);
        } else if (navigation.origin) {
          const origin = navigation.origin;
          const block = fresh.blocks.find((b) => b.id === origin.source_block_id);
          const turn = fresh.turns.find((t) => t.id === block?.turn_id);
          const node = sourceNodeForTurn(fresh.nodes, turn, fresh.turns);
          if (
            fresh.workspace.id !== origin.workspace_id ||
            !node ||
            !block ||
            turn?.id !== origin.turn_id ||
            turn.conversation_id !== origin.conversation_id ||
            block.content_hash !== origin.source_content_hash ||
            block.text_content?.slice(origin.selector.start_char, origin.selector.end_char) !==
              origin.selector.exact
          )
            throw new Error('来源已变化或已不在这张画布，引用快照仍完整保留。');
          const highlight = {
            blockId: block.id,
            start: origin.selector.start_char,
            end: origin.selector.end_char,
          };
          if (node.visibility === 'hidden') {
            setTrashTarget({ id: node.id, highlight });
            setTrashOpen(true);
          } else {
            open(node);
            setHighlight(highlight);
            moveTo(node.id);
          }
        }
        canvas.onNavigated(navigation.token);
      })
      .catch((error) => {
        if (alive) {
          fail(error);
          canvas.onNavigated(navigation.token);
        }
      });
    return () => {
      alive = false;
    };
  }, [canvas.navigation, canvas.visible, api, canvas.onNavigated, open, moveTo, fail]);
  const compile = async (inspect = true) => {
    const version = ++compileVersion.current;
    try {
      const result = await api<{ package: ContextPackage }>('/compile', {
        conversation_id: conversationId,
        prompt,
        selected_node_ids: selected,
        budget: { ...DEFAULT_BUDGET, target_context_tokens: budget },
      });
      if (version === compileVersion.current) {
        setPreview(result.package);
        setInspected({ pkg: result.package, historical: false });
        if (inspect) setPanel('context');
        return result.package;
      }
    } catch (e) {
      fail(e);
    }
  };
  // Summaries spend model quota, so they are only made on request. A current
  // preview is recompiled afterwards so the inspector shows the real effect.
  // New notes land in the middle of the current view unless a point was chosen.
  const viewCenter = () => {
    const view = localViewport.current ?? state?.workspace.settings.viewport;
    if (!view) return undefined;
    return {
      x: Math.round((window.innerWidth / 2 - view.x) / view.zoom - 150),
      y: Math.round((window.innerHeight / 2 - view.y) / view.zoom - 110),
    };
  };
  const saveNote = async (text: string, color: string) => {
    try {
      if (noteDialog?.edit) {
        await api('/notes/' + encodeURIComponent(noteDialog.edit.id), { text, color }, 'PUT');
        await refresh();
      } else {
        const result = await api<{ node: CanvasNode }>('/notes', {
          request_id: crypto.randomUUID(),
          text,
          color,
          position: noteDialog?.position ?? viewCenter(),
        });
        await refresh();
        setMode('canvas');
        moveTo(result.node.id);
      }
      setNoteDialog(null);
    } catch (e) {
      fail(e);
    }
  };
  // Asking from a note or reference opens a new conversation with it as context.
  const askAbout = (node: CanvasNode) =>
    void api<{ node: CanvasNode }>('/conversations', {
      title: ('關於 ' + node.title).slice(0, 160),
      position: { x: node.x + 480, y: node.y },
    })
      .then(async (result) => {
        await refresh();
        setSelected([node.id]);
        // An idea card already holds the question to ask next.
        const idea = noteMetadata(noteBlock(state!, node))?.idea;
        if (idea) setPrompts((previous) => ({ ...previous, [result.node.ref_id]: idea.prompt }));
        openOnCanvas(result.node);
      })
      .catch(fail);
  const brainstormSelection = async (selection: SelectedText) => {
    try {
      const result = await api<{ node: CanvasNode }>('/excerpts', {
        source_block_id: selection.block.id,
        source_content_hash: selection.block.content_hash,
        selector: selection.selector,
        branch: false,
      });
      await refresh();
      window.getSelection()?.removeAllRanges();
      setBrainstormNode(result.node);
    } catch (e) {
      fail(e);
    }
  };
  const summarize = async (targetConversation: string) => {
    if (summarizing) return;
    setSummarizing(targetConversation);
    try {
      await api('/summaries', {
        conversation_id: targetConversation,
        request_id: crypto.randomUUID(),
      });
      await refresh();
      if (preview && prompt.trim()) await compile(false);
    } catch (e) {
      fail(e);
      await refresh().catch(() => undefined);
    } finally {
      setSummarizing(null);
    }
  };
  const discardSummary = async (blockId: string) => {
    try {
      await api('/summaries/' + encodeURIComponent(blockId), {}, 'DELETE');
      await refresh();
      if (preview && prompt.trim()) await compile(false);
    } catch (e) {
      fail(e);
    }
  };
  const generate = async (
    targetConversation: string,
    retryId?: string,
    direct = false,
    submission?: { prompt: string; selected: string[]; nodeId: string; requestId?: string },
  ) => {
    const retryTurn = state?.turns.find((turn) => turn.id === retryId);
    let pkg = retryId
      ? state?.packages.find((p) => p.context_set_id === retryTurn?.input_context_set_id)
      : direct
        ? undefined
        : preview;
    if (!targetConversation || conversationBusy(targetConversation) || (!direct && !pkg)) return;
    const submittedPrompt = submission?.prompt ?? draftFor(targetConversation);
    if (direct && !submittedPrompt.trim()) return;
    const submittedSelection = submission?.selected ?? selected;
    const targetNodeId =
      submission?.nodeId ??
      state?.nodes.find((n) => n.ref_type === 'conversation' && n.ref_id === targetConversation)
        ?.id;
    const requestId = submission?.requestId ?? crypto.randomUUID();
    const job: GenerationJob = {
      prompt: pkg?.current_prompt || submittedPrompt.trim(),
      text: '',
      retryTurnId: retryId || null,
      contextSetId: pkg?.context_set_id || `direct-${requestId}`,
      controller: new AbortController(),
    };
    let started = false;
    updateJob(targetConversation, job);
    // The question moves into the thread as soon as it is sent. A failed request
    // puts it back so nothing typed is lost.
    if (!retryId)
      setPrompts((previous) =>
        previous[targetConversation] === submittedPrompt ||
        previous[targetConversation] === undefined
          ? { ...previous, [targetConversation]: '' }
          : previous,
      );
    setRequestErrors((previous) => {
      const next = { ...previous };
      delete next[targetConversation];
      return next;
    });
    setPanel(null);
    try {
      await streamAnswer(
        retryId ? '/retry' : direct ? '/send' : '/answer',
        retryId
          ? { turn_id: retryId }
          : direct
            ? {
                request_id: requestId,
                conversation_id: targetConversation,
                prompt: submittedPrompt,
                selected_node_ids: submittedSelection,
                budget: { ...DEFAULT_BUDGET, target_context_tokens: budget },
              }
            : { context_set_id: pkg!.context_set_id },
        (text) => {
          job.text = text;
          updateJob(targetConversation, { ...job });
        },
        {
          canvasId: canvas.id,
          signal: job.controller.signal,
          onStarted: (event) => {
            started = true;
            job.turnId = event.turn_id;
            job.contextSetId = event.context_set_id;
            pkg = event.package || pkg;
            if (!retryId)
              setPrompts((previous) =>
                previous[targetConversation] === submittedPrompt ||
                previous[targetConversation] === undefined
                  ? { ...previous, [targetConversation]: '' }
                  : previous,
              );
            updateJob(targetConversation, { ...job });
            void refresh().catch(fail);
          },
        },
      );
      if (!retryId)
        setPrompts((previous) =>
          previous[targetConversation] === submittedPrompt ||
          previous[targetConversation] === undefined
            ? { ...previous, [targetConversation]: '' }
            : previous,
        );
      if (activeRef.current === targetNodeId && selectedRef.current === submittedSelection)
        setSelected([]);
      if (pkg)
        setInspected((previous) =>
          previous?.pkg.context_set_id === pkg!.context_set_id
            ? { pkg: pkg!, historical: true }
            : previous,
        );
    } catch (error) {
      if (!retryId)
        setPrompts((previous) =>
          previous[targetConversation] === ''
            ? { ...previous, [targetConversation]: submittedPrompt }
            : previous,
        );
      const message = job.controller.signal.aborted
        ? '已停止這段回答，可使用原上下文重試。'
        : error instanceof Error
          ? error.message
          : '生成失敗';
      setRequestErrors((previous) => ({
        ...previous,
        [targetConversation]: { message, contextSetId: job.contextSetId },
      }));
      if (error instanceof ApiError && error.contextPackage && activeRef.current === targetNodeId) {
        pkg = error.contextPackage;
        setPreview(pkg);
        setInspected({ pkg, historical: false });
        setPanel('context');
      }
    } finally {
      try {
        await refresh();
      } catch (error) {
        fail(error);
      } finally {
        updateJob(targetConversation);
        setPreview((previous) =>
          started && previous?.context_set_id === job.contextSetId ? null : previous,
        );
      }
    }
  };
  const startNetwork = (node: CanvasNode, text: string, count: Directions) => {
    const references = selected;
    void network.start({
      node,
      prompt: text,
      count,
      selected: references,
      budget,
      accepted() {
        setPrompts((previous) => ({ ...previous, [node.ref_id]: '' }));
        setRequestErrors((previous) => ({
          ...previous,
          [node.ref_id]: { message: '', contextSetId: null },
        }));
        if (activeRef.current === node.id && selectedRef.current === references) setSelected([]);
      },
      completed(target, group) {
        if (activeRef.current !== node.id) return;
        open(target);
        setLocate(null);
        setReveal({ ids: group, tick: Date.now() });
      },
    });
  };
  const openChat = (node: CanvasNode) => {
    if (node.id !== activeId || node.collapsed) open(node);
    setPanel(null);
    setThoughtMapOpen(false);
    setMode('chat');
  };
  const begin = async (send: boolean, toCanvas = false) => {
    if (creating.current) return;
    creating.current = true;
    setSaving(true);
    const text = prompts[NEW_DRAFT] ?? '';
    const editor = document.querySelector<HTMLTextAreaElement>('.first-question textarea');
    const count = network.options(NEW_DRAFT, false).count;
    try {
      const { node } = await api<{ node: CanvasNode }>('/conversations', {
        title: UNTITLED_CONVERSATION,
      });
      await refresh();
      if (editor && !send) {
        const { selectionStart, selectionEnd, selectionDirection } = editor;
        positions.current.set(node.id, {
          reading: { top: 0 },
          highlight: null,
          editor: { id: 'prompt-' + node.id, selectionStart, selectionEnd, selectionDirection },
        });
      }
      setPrompts((previous) => ({ ...previous, [NEW_DRAFT]: '', [node.ref_id]: text }));
      if (count) network.options(node.ref_id, false).onChange(count);
      open(node);
      moveTo(node.id);
      if (toCanvas) setMode('canvas');
      if (send && count) startNetwork(node, text, count);
      else if (send)
        void generate(node.ref_id, undefined, true, { prompt: text, nodeId: node.id, selected });
    } catch (error) {
      fail(error);
    } finally {
      creating.current = false;
      setSaving(false);
    }
  };
  const showCanvas = () => {
    if (view === 'canvas') return;
    if (!conversationId && (prompts[NEW_DRAFT] || network.options(NEW_DRAFT, false).count)) {
      void begin(false, true);
      return;
    }
    setPanel(null);
    setMode('canvas');
    if (active) {
      const group = [...network.rounds.values()]
        .reverse()
        .find((steps) => steps.some((s) => s.node.id === active.id));
      if (group && group.length > 1) {
        setLocate(null);
        setReveal({ ids: group.map((s) => s.node.id), tick: Date.now() });
      } else moveTo(active.id);
    } else {
      setLocate(null);
      setReveal(null);
    }
  };
  const sendForks = async (node: CanvasNode) => {
    if (preparingRef.current.has(node.ref_id)) return;
    const drafts = forkDrafts[node.ref_id] ?? [];
    if (!drafts.length || drafts.some((d) => !d.prompt.trim())) return;
    preparingRef.current.add(node.ref_id);
    setPreparingForks([...preparingRef.current]);
    const mainPrompt = draftFor(node.ref_id);
    const sendMain = !conversationBusy(node.ref_id) && !!mainPrompt.trim();
    const submittedSelection = selected;
    try {
      const { branches } = await api<{
        branches: { conversation: Conversation; node: CanvasNode }[];
      }>('/forks', {
        conversation_id: node.ref_id,
        branches: drafts.map((d) => ({ request_id: d.id, mode: d.mode, prompt: d.prompt })),
      });
      await refresh();
      setForkDrafts((previous) => ({
        ...previous,
        [node.ref_id]: (previous[node.ref_id] ?? []).filter(
          (d) => !drafts.some((sent) => sent.id === d.id),
        ),
      }));
      setPrompts((previous) => ({
        ...previous,
        ...Object.fromEntries(
          branches.map((b) => [b.conversation.id, b.conversation.fork_origin!.initial_prompt]),
        ),
      }));
      invalidate();
      const tasks = branches.map((b) =>
        generate(b.conversation.id, undefined, true, {
          prompt: b.conversation.fork_origin!.initial_prompt,
          selected: [],
          nodeId: b.node.id,
          requestId: b.conversation.fork_origin!.request_id,
        }),
      );
      if (sendMain)
        tasks.push(
          generate(node.ref_id, undefined, true, {
            prompt: mainPrompt,
            selected: submittedSelection,
            nodeId: node.id,
          }),
        );
      void Promise.allSettled(tasks);
    } catch (error) {
      fail(error);
    } finally {
      preparingRef.current.delete(node.ref_id);
      setPreparingForks([...preparingRef.current]);
    }
  };
  const cancel = async (targetConversation: string) => {
    if (network.run?.members.includes(targetConversation)) {
      network.cancel();
      return;
    }
    const job = jobsRef.current[targetConversation];
    const turnId =
      job?.turnId ||
      state?.turns.find(
        (turn) => turn.conversation_id === targetConversation && turn.status === 'streaming',
      )?.id;
    if (turnId) {
      try {
        await api('/answers/' + encodeURIComponent(turnId) + '/cancel', {});
      } catch (error) {
        fail(error);
      }
    } else job?.controller.abort();
  };
  if (!canvas.visible) return null;
  if (!state)
    return (
      <div className="loading-screen">
        <Network size={32} />
        <h1>Synduck</h1>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button
              className="primary"
              onClick={() => {
                setError('');
                void refresh().catch(fail);
              }}
            >
              重试连接
            </button>
          </>
        ) : (
          <p>
            <LoaderCircle className="spin" size={16} />
            正在打开你的思考空间…
          </p>
        )}
      </div>
    );
  const renderFocus = (node: CanvasNode, ready: boolean) => {
    const options = network.options(
      node.ref_id,
      conversationBusy(node.ref_id) || preparingForks.includes(node.ref_id),
    );
    return (
      <Focus
        key={node.id}
        positions={positions.current}
        network={options}
        networkRun={network.run?.members.includes(node.ref_id) ? network.run : undefined}
        onNetworkCancel={network.cancel}
        rounds={network.rounds}
        state={state}
        node={node}
        active={node.id === activeId && canvas.visible}
        inputReady={ready}
        locked={conversationBusy(node.ref_id)}
        prompt={draftFor(node.ref_id)}
        forkDrafts={forkDrafts[node.ref_id] ?? []}
        preparingForks={preparingForks.includes(node.ref_id)}
        onForkDrafts={(drafts) => {
          setForkDrafts((previous) => ({ ...previous, [node.ref_id]: drafts }));
        }}
        onSendForks={() => void sendForks(node)}
        onError={fail}
        onAppendExcerpt={setAppendSelection}
        onEditMemo={setMemoDialog}
        onRemoveSource={(id) => void removeSource(node.ref_id, id)}
        onOpenNode={openOnCanvas}
        budget={budget}
        preview={node.id === activeId ? preview : null}
        busy={conversationBusy(node.ref_id)}
        draft={jobs[node.ref_id]?.text || ''}
        pendingInput={jobs[node.ref_id] || null}
        requestError={
          state.turns.some(
            (turn) =>
              turn.conversation_id === node.ref_id &&
              turn.input_context_set_id === requestErrors[node.ref_id]?.contextSetId &&
              turn.status === 'error' &&
              turn.error === requestErrors[node.ref_id]?.message,
          )
            ? ''
            : requestErrors[node.ref_id]?.message || ''
        }
        onCancel={() => void cancel(node.ref_id)}
        highlight={node.id === activeId ? highlight : null}
        onOpen={() => {
          open(node);
          moveTo(node.id);
        }}
        onClose={() => {
          setActiveId(null);
          invalidate();
        }}
        onPrompt={(value) => {
          setPrompts((p) => ({ ...p, [node.ref_id]: value }));
          invalidate();
        }}
        onBudget={(value) => {
          setBudget(value);
          invalidate();
        }}
        onCompile={() => void compile()}
        onSend={() => void generate(node.ref_id)}
        onSendDirect={() =>
          options.count
            ? startNetwork(node, draftFor(node.ref_id), options.count)
            : void generate(node.ref_id, undefined, true)
        }
        onExcerpt={(s, b) => void excerpt(s, b)}
        onBrainstormSelection={(s) => void brainstormSelection(s)}
        onBranch={(e) => void branch(e)}
        onSource={source}
        onReference={canvas.onReference}
        onExternalSource={canvas.onSourceJump}
        referenceSelected={selected.includes(node.id)}
        onSelectReference={() => select(node.id)}
        onAskReference={() => askAbout(node)}
        onInspect={(pkg) => {
          setInspected({ pkg, historical: true });
          setPanel('context');
        }}
        onRetry={(id) => void generate(node.ref_id, id)}
      />
    );
  };
  const openImport = () => {
    setReferencePosition(undefined);
    setReferenceDialog(true);
  };
  return (
    <div
      className="app-shell canvas-first"
      data-view={view}
      data-canvas-style={appearance}
      onKeyDown={(event) => {
        // The browser owns text editing, shortcuts and IME candidate keys.
        // Let keyup bubble so a modifier pressed before entering the editor can
        // release React Flow's global shortcut state; never prevent default input.
        if (
          event.target instanceof Element &&
          event.target.closest('input,textarea,select,[contenteditable],.nokey')
        )
          event.stopPropagation();
      }}
    >
      <header className="board-header">
        <div className="board-identity">
          {view === 'chat' && (
            <button
              className="rail-toggle"
              title="對話列表"
              aria-label="開關對話列表"
              aria-expanded={rail}
              onClick={() => setRail(!rail)}
            >
              <PanelLeft size={18} />
            </button>
          )}
          <img src="/icon.svg" width="30" height="30" alt="" />
          <strong>Synduck</strong>
          <span className="board-divider" />
          {canvas.switcher}
          {busy && (
            <span className="output-status generation-count" role="status">
              <LoaderCircle className="spin" size={12} />
              {network.run
                ? '網狀思考中'
                : runningConversations.size
                  ? `${runningConversations.size} 段回答生成中`
                  : '正在准备分支'}
            </span>
          )}
        </div>
        <nav className="view-switch" aria-label="檢視模式">
          <button
            aria-label="對話模式"
            aria-pressed={view === 'chat'}
            onClick={() => {
              if (view === 'chat') return;
              const node =
                active?.ref_type === 'conversation'
                  ? active
                  : state.nodes.find(
                      (n) => n.ref_type === 'conversation' && n.visibility !== 'hidden',
                    );
              if (node) openChat(node);
              else {
                setActiveId(null);
                setMode('chat');
                setPanel(null);
              }
            }}
          >
            <MessageSquare size={15} />
            對話
          </button>
          <button
            aria-label="畫布模式"
            aria-pressed={view === 'canvas'}
            disabled={saving}
            onClick={showCanvas}
          >
            <LayoutGrid size={15} />
            畫布
          </button>
        </nav>
        <div className="board-menu">
          <button
            className="mode-pill thought-map-trigger"
            aria-label="思路圖"
            aria-pressed={thoughtMapOpen}
            onClick={() => {
              setThoughtMapOpen(!thoughtMapOpen);
              setPanel(null);
            }}
          >
            <Network size={15} />
            <span>思路圖</span>
          </button>
          <ConnectionsControl onOpen={() => setConnectionsDialog(true)} />
          <LocalControl
            onOpen={() => {
              setLocalDialog(true);
            }}
          />
          <UpdateControl
            canInstall={
              !busy &&
              !canvas.globalBusy &&
              !canvas.globalDirty &&
              !preparingForks.length &&
              !Object.values(prompts).some((text) => text.trim()) &&
              !Object.values(forkDrafts).some((drafts) => drafts.length)
            }
          />
          <button
            className="mode-pill model-trigger"
            aria-label="模型與登入"
            disabled={busy || canvas.globalBusy}
            onClick={() => setModelDialog(true)}
          >
            <span className="status-dot" />
            {state.provider.demo
              ? '本地演示'
              : state.provider.name === 'codex'
                ? 'ChatGPT / Codex'
                : state.provider.model || '待配置模型'}
          </button>
          <button
            className="icon-button"
            aria-label="工作区菜单"
            title="工作区菜单"
            aria-haspopup="menu"
            aria-expanded={!!workspaceMenu}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setWorkspaceMenu((previous) =>
                previous ? null : { x: rect.right - 210, y: rect.bottom + 8 },
              );
            }}
          >
            <MoreHorizontal size={20} />
          </button>
        </div>
      </header>
      {memoDialog && (
        <ExcerptMemoDialog
          initial={excerptMemo(state, memoDialog)?.text_content ?? ''}
          onClose={() => setMemoDialog(null)}
          onSave={async (text) => {
            await api(
              '/excerpts/' + encodeURIComponent(memoDialog.id) + '/memo',
              {
                text,
                expected_block_id: memoDialog.memo_block_id ?? null,
              },
              'PUT',
            );
            invalidate();
            await refresh();
            setMemoDialog(null);
          }}
        />
      )}
      {appendSelection && (
        <AppendExcerptDialog
          state={state}
          onAppend={appendExcerpt}
          onClose={() => setAppendSelection(null)}
        />
      )}

      {view === 'chat' ? (
        <ChatShell
          state={state}
          active={active}
          expanded={rail}
          onToggle={() => setRail(!rail)}
          running={runningConversations}
          onOpen={openChat}
          onNew={() => {
            if (!active) {
              void begin(false);
              return;
            }
            setActiveId(null);
            setSelected([]);
            setPanel(null);
            invalidate();
          }}
          onMap={() => setThoughtMapOpen(true)}
          onNote={() => setNoteDialog({})}
          onImport={openImport}
          onTrash={() => {
            setTrashTarget(null);
            setTrashOpen(true);
          }}
          onContext={() => setPanel(panel === 'context' ? null : 'context')}
          selected={selected}
          onCanvas={showCanvas}
        >
          {active?.ref_type === 'conversation' ? (
            renderFocus(active, true)
          ) : (
            <StartChat
              prompt={prompts[NEW_DRAFT] ?? ''}
              onPrompt={(text) => setPrompts((prev) => ({ ...prev, [NEW_DRAFT]: text }))}
              onSend={() => void begin(true)}
              onImport={openImport}
              saving={saving}
              network={network.options(NEW_DRAFT, saving)}
            />
          )}
        </ChatShell>
      ) : (
        <>
          <main className="canvas-stage" aria-label="思考畫布">
            <ReactFlowProvider key={canvasEpoch}>
              <Canvas
                state={state}
                onChat={openChat}
                onResize={async (id, patch) => {
                  await api('/nodes/' + encodeURIComponent(id), patch, 'PATCH');
                  await refresh();
                }}
                initialViewport={localViewport.current}
                activeNode={activeId}
                selected={selected}
                locate={locate}
                reveal={reveal}
                tool={tool}
                traceEpoch={traceEpoch}
                onTraceCount={setTraceCount}
                onOpenTrace={setTraceId}
                locked={cardActionBusy}
                busyNodeIds={state.nodes.filter(nodeBusy).map((node) => node.id)}
                onDelete={requestDelete}
                onRename={(node) => {
                  setRenameTarget(node);
                  setRenameTitle(node.title);
                }}
                onSummarize={(node) => void summarize(node.ref_id)}
                onEditMemo={(node) => {
                  const e = state.excerpts.find((e) => e.id === node.ref_id);
                  if (e) setMemoDialog(e);
                }}
                onNoteAt={(position) => setNoteDialog({ position })}
                onEditNote={(node) => setNoteDialog({ edit: node })}
                onAskNote={askAbout}
                onBrainstorm={setBrainstormNode}
                onGraphChanged={async () => {
                  await refresh();
                  invalidate();
                }}
                summarizing={summarizing}
                onBranch={(node) => {
                  const excerpt = state.excerpts.find((e) => e.id === node.ref_id);
                  if (excerpt) void branch(excerpt);
                }}
                onSource={(node) => {
                  const excerpt = state.excerpts.find((e) => e.id === node.ref_id);
                  if (excerpt) source(excerpt);
                }}
                onTrash={() => {
                  setTrashTarget(null);
                  setTrashOpen(true);
                }}
                onError={fail}
                onFold={(node) => {
                  void api(
                    '/nodes/' + encodeURIComponent(node.id),
                    { collapsed: !node.collapsed },
                    'PATCH',
                  )
                    .then(refresh)
                    .catch(fail);
                }}
                onOpen={openOnCanvas}
                onSelect={select}
                onControl={control}
                onCreateAt={(position) => {
                  void create(position);
                }}
                onImportAt={(position) => {
                  setReferencePosition(position);
                  setReferenceDialog(true);
                }}
                onMove={(id, x, y) => {
                  void api(`/nodes/${id}`, { x, y }, 'PATCH')
                    .then(() => refresh())
                    .catch(fail);
                }}
                onViewport={(v) => {
                  localViewport.current = v;
                  canvas.onView(canvas.id, { activeId, selected, budget, viewport: v });
                  pendingViewport.current = v;
                  if (viewportTimer.current) clearTimeout(viewportTimer.current);
                  viewportTimer.current = setTimeout(() => {
                    pendingViewport.current = null;
                    void api('/workspace', { viewport: v }, 'PATCH').catch(fail);
                  }, 350);
                }}
                renderContent={renderFocus}
              />
            </ReactFlowProvider>
            {!state.nodes.some((n) => n.visibility !== 'hidden') && !traceCount && (
              <div className="board-empty">
                <span className="empty-symbol">
                  <Network size={30} strokeWidth={1.4} />
                </span>
                <button
                  className="primary"
                  aria-label="開始第一段對話"
                  title="開始第一段對話"
                  onClick={() => void create()}
                >
                  <Plus size={18} />
                </button>
              </div>
            )}
          </main>
          <nav className="canvas-tools" aria-label="工作區分頁">
            <button
              className="desktop-tool"
              title="選取工具"
              aria-label="選取工具"
              aria-pressed={tool === 'select'}
              onClick={() => setTool('select')}
            >
              <MousePointer2 size={18} />
            </button>
            <button
              className="desktop-tool"
              title="平移工具"
              aria-label="平移工具"
              aria-pressed={tool === 'hand'}
              onClick={() => setTool('hand')}
            >
              <Hand size={18} />
            </button>
            <span className="tool-divider desktop-tool" />
            <button
              className="new-canvas-conversation"
              aria-label="新建对话"
              title="新建对话"
              onClick={() => void create()}
            >
              <Plus size={18} />
              <span className="sr-only">提問</span>
            </button>
            <button aria-label="新增筆記" title="新增筆記" onClick={() => setNoteDialog({})}>
              <StickyNote size={18} />
            </button>
            <span className="tool-divider" />
            <button
              aria-label="匯入參考"
              title="匯入文件或貼上文字"
              onClick={() => {
                setReferencePosition(undefined);
                setReferenceDialog(true);
              }}
            >
              <FilePlus2 size={18} />
              <span className="sr-only">參考</span>
            </button>
            <button
              aria-label="畫布"
              aria-pressed={panel === null}
              title="回到畫布"
              onClick={() => setPanel(null)}
            >
              <Network size={18} />
              <span className="sr-only">畫布</span>
            </button>
            <button
              aria-label="對話"
              aria-pressed={panel === 'conversations'}
              title="對話列表"
              onClick={() => setPanel(panel === 'conversations' ? null : 'conversations')}
            >
              <MessageSquare size={18} />
              <span className="sr-only">對話</span>
            </button>
            <button
              aria-label="上下文"
              aria-pressed={panel === 'context'}
              title="上下文檢查器"
              onClick={() => setPanel(panel === 'context' ? null : 'context')}
            >
              <ScanLine size={18} />
              <span className="sr-only">上下文</span>
              {selected.length > 0 && <span className="tool-badge">{selected.length}</span>}
            </button>
            <button
              aria-label="回收桶"
              title="回收桶"
              onClick={() => {
                setTrashTarget(null);
                setTrashOpen(true);
              }}
            >
              <Trash2 size={18} />
            </button>
          </nav>
        </>
      )}
      {panel && (
        <section
          className={`board-drawer ${panel}`}
          aria-label={panel === 'context' ? '上下文面板' : '對話面板'}
        >
          <button
            className="drawer-close icon-button"
            aria-label="關閉面板"
            onClick={() => setPanel(null)}
          >
            <X size={18} />
          </button>
          {panel === 'context' ? (
            <Inspector
              state={state}
              pkg={inspected?.pkg || null}
              historical={inspected?.historical || false}
              selected={selected}
              summarizing={summarizing}
              onSummarize={(id) => void summarize(id)}
              onDiscardSummary={(id) => void discardSummary(id)}
              onLocate={(id) => {
                setPanel(null);
                if (state.nodes.some((node) => node.id === id && node.visibility === 'hidden')) {
                  setTrashTarget({ id });
                  setTrashOpen(true);
                } else {
                  const node = state.nodes.find((n) => n.id === id);
                  const owner =
                    node?.ref_type === 'excerpt'
                      ? state.excerpts.find(
                          (e) =>
                            e.id !== node.ref_id && e.collection_source_ids?.includes(node.ref_id),
                        )
                      : undefined;
                  const target = owner
                    ? state.nodes.find(
                        (n) =>
                          n.ref_type === 'excerpt' &&
                          n.ref_id === owner.id &&
                          n.visibility !== 'hidden',
                      )
                    : node;
                  if (target) openOnCanvas(target);
                }
              }}
            />
          ) : (
            <>
              <h2>對話</h2>
              <nav className="conversation-list" aria-label="对话列表">
                {state.conversations
                  .filter((c) =>
                    state.nodes.some(
                      (n) =>
                        n.ref_type === 'conversation' &&
                        n.ref_id === c.id &&
                        n.visibility !== 'hidden',
                    ),
                  )
                  .map((c) => (
                    <button
                      key={c.id}
                      className={c.id === conversationId ? 'current' : ''}
                      onClick={() => {
                        const n = state.nodes.find(
                          (n) => n.ref_type === 'conversation' && n.ref_id === c.id,
                        );
                        if (n) {
                          open(n);
                          moveTo(n.id);
                        }
                      }}
                    >
                      {c.branch_origin_excerpt_id || c.fork_origin ? (
                        <GitBranch size={14} />
                      ) : (
                        <MessageSquare size={14} />
                      )}
                      <span>{c.title}</span>
                      {conversationBusy(c.id) && (
                        <LoaderCircle className="spin" size={12} aria-label="生成中" />
                      )}
                    </button>
                  ))}
              </nav>
              {!state.nodes.some(
                (n) => n.ref_type === 'conversation' && n.visibility !== 'hidden',
              ) && <p className="drawer-caption">尚無對話</p>}
            </>
          )}
        </section>
      )}
      {thoughtMapOpen && (
        <ThoughtMap
          state={state}
          activeId={activeId}
          running={runningConversations}
          onChat={openChat}
          onClose={() => setThoughtMapOpen(false)}
          onOpen={(node) => {
            setThoughtMapOpen(false);
            setMode('canvas');
            openOnCanvas(node);
          }}
          onMerge={setMergeNodes}
          onExplore={(node) => {
            setThoughtMapOpen(false);
            setBrainstormNode(node);
          }}
          onFork={async (node, question) => {
            const { branches } = await api<{ branches: { node: CanvasNode }[] }>('/forks', {
              conversation_id: node.ref_id,
              branches: [{ request_id: crypto.randomUUID(), mode: 'fork', prompt: question }],
            });
            await refresh();
            setThoughtMapOpen(false);
            openOnCanvas(branches[0].node);
          }}
        />
      )}
      {mergeNodes && (
        <MergeDialog
          state={state}
          nodes={mergeNodes}
          onClose={() => setMergeNodes(null)}
          onCreated={async (node) => {
            await refresh();
            setMergeNodes(null);
            setThoughtMapOpen(false);
            setSelected([]);
            invalidate();
            openOnCanvas(node);
          }}
        />
      )}
      {lastDeleted && (
        <div className="canvas-undo" role="status">
          <span>已刪除「{lastDeleted.title}」</span>
          <button
            disabled={cardActionBusy}
            onClick={() => {
              void restoreCard(lastDeleted.id);
            }}
          >
            <RotateCcw size={15} />
            復原
          </button>
          <button
            className="icon-button"
            aria-label="關閉刪除提示"
            onClick={() => setLastDeleted(null)}
          >
            <X size={15} />
          </button>
        </div>
      )}
      {trashOpen && (
        <TrashDialog
          state={state}
          target={trashTarget}
          busy={cardActionBusy}
          onRestore={restoreCard}
          onClose={() => setTrashOpen(false)}
        />
      )}
      {renameTarget && (
        <div className="modal-backdrop" onClick={() => !cardActionBusy && setRenameTarget(null)}>
          <form
            className="modal nokey"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rename-title"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !cardActionBusy) setRenameTarget(null);
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (nodeBusy(renameTarget) || cardActionBusy) return;
              setCardActionBusy(true);
              void api('/nodes/' + encodeURIComponent(renameTarget.id) + '/rename', {
                title: renameTitle.trim(),
              })
                .then(async () => {
                  await refresh();
                  setRenameTarget(null);
                  invalidate();
                })
                .catch(fail)
                .finally(() => setCardActionBusy(false));
            }}
          >
            <h2 id="rename-title">重新命名卡片</h2>
            <label htmlFor="rename-card">卡片名稱</label>
            <input
              autoFocus
              id="rename-card"
              value={renameTitle}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setRenameTitle(event.target.value)}
              maxLength={160}
            />
            <div className="modal-actions">
              <button
                type="button"
                className="secondary"
                disabled={cardActionBusy}
                onClick={() => setRenameTarget(null)}
              >
                取消
              </button>
              <button
                className="primary"
                disabled={nodeBusy(renameTarget) || cardActionBusy || !renameTitle.trim()}
              >
                儲存名稱
              </button>
            </div>
          </form>
        </div>
      )}
      {pendingDelete && (
        <div className="modal-backdrop" onClick={keepCard}>
          <section
            className="modal nokey"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-title"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') keepCard();
            }}
          >
            <h2 id="delete-title">卡片還有未送出的文字</h2>
            <p>
              要刪除「{pendingDelete.title}
              」嗎？卡片可從回收桶還原，尚未送出的草稿只會保留在這次「復原」提示中，關閉頁面後不會保存。
            </p>
            <div className="modal-actions">
              <button autoFocus className="secondary" disabled={cardActionBusy} onClick={keepCard}>
                保留卡片
              </button>
              <button
                className="primary danger"
                disabled={nodeBusy(pendingDelete) || cardActionBusy}
                onClick={() => {
                  void deleteCard(pendingDelete);
                }}
              >
                刪除卡片
              </button>
            </div>
          </section>
        </div>
      )}
      {modelDialog && (
        <ModelDialog
          provider={state.provider.name}
          onClose={() => setModelDialog(false)}
          onChanged={async () => {
            invalidate();
            await refresh();
          }}
        />
      )}
      {error && (
        <div className="error-toast" role="alert">
          <span>{error}</span>
          <button onClick={() => setError('')} aria-label="关闭错误">
            <X size={16} />
          </button>
        </div>
      )}
      {noteDialog && (
        <NoteDialog
          editing={!!noteDialog.edit}
          initial={(() => {
            const block = noteDialog.edit && noteBlock(state, noteDialog.edit);
            const meta = noteMetadata(block);
            return block && meta
              ? { text: block.text_content ?? '', color: meta.color }
              : undefined;
          })()}
          onSave={saveNote}
          onClose={() => setNoteDialog(null)}
        />
      )}
      {brainstormNode && (
        <BrainstormDialog
          node={brainstormNode}
          onClose={() => setBrainstormNode(null)}
          onAccepted={async (nodes) => {
            await refresh();
            setBrainstormNode(null);
            setActiveId(null);
            setMode('canvas');
            setLocate(null);
            setReveal({ ids: [brainstormNode.id, ...nodes.map((n) => n.id)], tick: Date.now() });
          }}
        />
      )}
      {referenceDialog && (
        <ReferenceDialog
          position={referencePosition}
          onClose={() => setReferenceDialog(false)}
          onImported={async (node) => {
            await refresh();
            setReferenceDialog(false);
            openOnCanvas(node);
            invalidate();
          }}
        />
      )}
      {help && (
        <div className="modal-backdrop" onClick={() => setHelp(false)}>
          <section
            className="modal help-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="help-title"
            onClick={(e) => e.stopPropagation()}
          >
            <button className="modal-close" aria-label="关闭帮助" onClick={() => setHelp(false)}>
              <X size={18} />
            </button>
            <h2 id="help-title">从对话，到思考地图。</h2>
            <ol>
              <li>
                <MessageSquare size={18} />
                <span>
                  <strong>提出一个问题</strong>
                  雙擊畫布空白處建立對話；不同對話可以同時生成，各自停止。同一段對話依序提問。
                </span>
              </li>
              <li>
                <GitBranch size={18} />
                <span>
                  <strong>选中文字，长出分支</strong>
                  在任何卡片選取文字，點「延伸提問」建立相連的分支，原文與來源會一起保留。
                </span>
              </li>
              <li>
                <ScanLine size={18} />
                <span>
                  <strong>决定模型会看到什么</strong>
                  選擇、固定或排除卡片，需要時打開下方的上下文檢查器。
                </span>
              </li>
            </ol>
            <p className="quiet-note">
              示範模式不呼叫 AI。點擊上方「模型與登入」可連接 ChatGPT 帳號或選擇 API 模式。
            </p>
            <button className="primary" onClick={() => setHelp(false)}>
              开始探索
            </button>
          </section>
        </div>
      )}
      {workspaceMenu && (
        <ContextMenu
          x={workspaceMenu.x}
          y={workspaceMenu.y}
          onClose={closeWorkspaceMenu}
          actions={[
            { label: '画布外观', icon: <Palette size={16} />, run: () => setAppearanceOpen(true) },
            {
              label: '备份与恢复',
              icon: <FolderArchive size={16} />,
              disabled: busy,
              run: () => setProjectDialog(true),
            },
            { label: '使用帮助', icon: <CircleHelp size={16} />, run: () => setHelp(true) },
          ]}
        />
      )}
      {appearanceOpen && (
        <AppearanceDialog
          value={appearance}
          onChange={setAppearance}
          onClose={() => setAppearanceOpen(false)}
        />
      )}
      {projectDialog && (
        <ProjectDialog
          onClose={() => setProjectDialog(false)}
          onImported={async () => {
            if (viewportTimer.current) clearTimeout(viewportTimer.current);
            pendingViewport.current = null;
            localViewport.current = undefined;
            canvas.onView(canvas.id, { activeId: null, selected: [], budget });
            invalidate();
            setActiveId(null);
            setSelected([]);
            setPrompts({});
            setForkDrafts({});
            setMemoDialog(null);
            setAppendSelection(null);
            setRequestErrors({});
            setInspected(null);
            setHighlight(null);
            setLocate(null);
            await refresh();
            positions.current.clear();
            setMode('canvas');
            setCanvasEpoch((epoch) => epoch + 1);
            setProjectDialog(false);
            canvas.onCatalogChange();
          }}
        />
      )}
      {connectionsDialog && <ConnectionsDialog onClose={() => setConnectionsDialog(false)} />}
      {localDialog && (
        <LocalDialog
          onShowTrace={async (id) => {
            const current = await api<{ traces: { task_id: string }[] }>('/local/canvas');
            const traces = await api<{ task_id: string; x: number; y: number }[]>('/local/canvas', {
              task_id: id,
              pinned: true,
              ...(current.traces.some((trace) => trace.task_id === id)
                ? {}
                : {
                    x: Math.max(0, ...state.nodes.map((node) => node.x)) + 480,
                    y: current.traces.length * 520,
                  }),
            });
            setTraceEpoch((epoch) => epoch + 1);
            const trace = traces.find((trace) => trace.task_id === id);
            if (trace) setMode('canvas');
            if (trace) setLocate({ id: 'trace:' + id, tick: Date.now() });
          }}
          onClose={() => {
            setLocalDialog(false);
          }}
          contextId={preview?.sendable ? preview.context_set_id : undefined}
          onUseResult={async (text) => {
            let node = active?.ref_type === 'conversation' ? active : null;
            if (!node) {
              const created = await api<{ node: CanvasNode }>('/conversations', {
                title: '本地任務記錄',
              });
              await refresh();
              node = created.node;
              setActiveId(node.id);
              moveTo(node.id);
            }
            const refId = node.ref_id;
            setPrompts((previous) => ({
              ...previous,
              [refId]: [previous[refId], text].filter(Boolean).join('\n\n'),
            }));
            invalidate();
          }}
        />
      )}
      {traceId && (
        <TraceDialog
          id={traceId}
          onClose={() => setTraceId('')}
          onContext={(id) => {
            const pkg = state.packages.find((pkg) => pkg.package_id === id);
            if (pkg) {
              setInspected({ pkg, historical: true });
              setPanel('context');
              setTraceId('');
            } else setError('此任務的上下文包不在目前畫布；可在匯出紀錄中查看來源 ID。');
          }}
        />
      )}
    </div>
  );
}
