import { openDesktopIntent } from '@nimiplatform/kit/shell/renderer/bridge';
import type { NimiShellLocale } from '@nimiplatform/app-shell';
import { useZhiyuCopy } from '../../production/locale.js';
import type {
  ZhiyuHandoffReceiver,
  ZhiyuHandoffSubmitPayload,
  ZhiyuHandoffSubmitResult,
} from '../../renderer/work-handoff.js';
import { handoffCopy } from './handoff-copy.js';
import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Briefcase, Clock, Info, ShieldCheck, Trash2, X } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nimiplatform/kit/ui';
import {
  buildEditableHandoffBriefDraft,
  composeHandoffBriefPayload,
  countUnicodeCodePoints,
  formatHandoffBriefPreview,
  MAX_HANDOFF_BRIEF_CHARS,
  submitZhiyuWorkHandoff,
  type ZhiyuHandoffBriefPoint,
} from './zhiyu-work-handoff';

const EMPTY_TOPIC_HINTS: readonly string[] = [];

export type ZhiyuWorkHandoffDialogProps = {
  readonly open: boolean;
  readonly conversationAnchorId: string;
  readonly signal: AbortSignal | null;
  readonly drafts: ZhiyuHandoffDrafts;
  readonly partnerName: string;
  readonly agentHandle: string | null;
  readonly currentDraft: string;
  readonly recentTopicHints?: readonly string[];
  readonly onClose: () => void;
};

type RecordedHandoffSubmission = HandoffAttempt & {
  readonly receipt: ZhiyuHandoffSubmitResult;
  readonly seenWhileOpen?: boolean;
};

type ActiveHandoffRequest = HandoffAttempt & {
  readonly signal: AbortSignal;
};

type HandoffAttempt = {
  readonly payload: ZhiyuHandoffSubmitPayload;
  readonly receiver: ZhiyuHandoffReceiver;
};

type HandoffScopeState = {
  initialized: boolean;
  goal: string;
  points: readonly ZhiyuHandoffBriefPoint[];
  extraNotes: string;
  // Heading text is part of the signed-off brief and its retry identity.
  briefLanguage: NimiShellLocale;
  hasDraftEdits: boolean;
  reconfirmed: boolean;
  error: { kind: 'unknown' | 'multiple' | 'failed' | 'receiverChanged'; detail?: string } | null;
  rejectedOutcome: 'AMBIGUOUS_CANDIDATES' | null;
  activeRequest: ActiveHandoffRequest | null;
  inFlightSubmission: RecordedHandoffSubmission | null;
  acceptedSubmission: RecordedHandoffSubmission | null;
  unconfirmedAttempt: HandoffAttempt | null;
  dialogOpen: boolean;
};

type HandoffScopeEntry = {
  state: HandoffScopeState;
  readonly listeners: Set<() => void>;
};

type HandoffScopes = {
  senderScopeRef: string;
  byConversation: Map<string, HandoffScopeEntry>;
};
export type ZhiyuHandoffDrafts = { verified?: HandoffScopes };

function createEmptyScopeState(): HandoffScopeState {
  return {
    initialized: false,
    goal: '',
    points: [],
    extraNotes: '',
    briefLanguage: 'zh',
    hasDraftEdits: false,
    reconfirmed: false,
    error: null,
    rejectedOutcome: null,
    activeRequest: null,
    inFlightSubmission: null,
    acceptedSubmission: null,
    unconfirmedAttempt: null,
    dialogOpen: false,
  };
}

function getOrCreateScopeEntry(handoffScopes: HandoffScopes, scopeKey: string): HandoffScopeEntry {
  let entry = handoffScopes.byConversation.get(scopeKey);
  if (!entry) {
    entry = {
      state: createEmptyScopeState(),
      listeners: new Set(),
    };
    handoffScopes.byConversation.set(scopeKey, entry);
  }
  return entry;
}

function shouldRetainScopeEntry(entry: HandoffScopeEntry): boolean {
  return (
    entry.listeners.size > 0
    || entry.state.dialogOpen
    || shouldPreserveScopeOnOpen(entry.state)
  );
}

function pruneScopeIfIdle(handoffScopes: HandoffScopes, scopeKey: string): void {
  const entry = handoffScopes.byConversation.get(scopeKey);
  if (entry && !shouldRetainScopeEntry(entry)) {
    handoffScopes.byConversation.delete(scopeKey);
  }
}

function updateScopeState(handoffScopes: HandoffScopes, scopeKey: string, updater: (prev: HandoffScopeState) => HandoffScopeState): void {
  const entry = getOrCreateScopeEntry(handoffScopes, scopeKey);
  const next = updater(entry.state);
  if (next === entry.state) {
    pruneScopeIfIdle(handoffScopes, scopeKey);
    return;
  }
  entry.state = next;
  // Write the pending version before dispatch, including later edits to the next
  // draft. Never send unselected conversation hints to the window recovery cache.
  const pending = next.activeRequest ?? next.unconfirmedAttempt;
  const draft = shouldPreserveScopeOnOpen(next) ? JSON.stringify({
    goal: next.goal,
    points: next.points.filter(point => point.selected || point.edited),
    extraNotes: next.extraNotes,
    briefLanguage: next.briefLanguage,
    hasDraftEdits: next.hasDraftEdits,
    acceptedSubmission: next.acceptedSubmission,
    inFlightSubmission: next.inFlightSubmission,
    unconfirmedAttempt: pending && { payload: pending.payload, receiver: pending.receiver },
    error: pending ? { kind: 'unknown' } : next.error && { kind: next.error.kind },
    rejectedOutcome: next.rejectedOutcome,
  }) : null;
  window.__nimiZhiyuWorkHandoff!.saveDraft(handoffScopes.senderScopeRef, scopeKey, draft);
  for (const listener of entry.listeners) {
    listener();
  }
  pruneScopeIfIdle(handoffScopes, scopeKey);
}

function buildSeededDraftFields(input: {
  readonly language: NimiShellLocale;
  readonly partnerName: string;
  readonly currentDraft: string;
  readonly recentTopicHints: readonly string[];
}): Pick<HandoffScopeState, 'initialized' | 'goal' | 'points' | 'extraNotes' | 'briefLanguage'> {
  const draft = buildEditableHandoffBriefDraft(input);
  return {
    initialized: true,
    goal: draft.goal,
    points: draft.points,
    extraNotes: draft.extraNotes,
    briefLanguage: input.language,
  };
}

function shouldPreserveScopeOnOpen(state: HandoffScopeState): boolean {
  if (!state.initialized) return false;
  return (
    state.activeRequest !== null
    || state.inFlightSubmission !== null
    || state.unconfirmedAttempt !== null
    || state.error !== null
    || state.hasDraftEdits
    || Boolean(state.acceptedSubmission && state.acceptedSubmission.seenWhileOpen === false)
  );
}

function HandoffReceipt({ submission, showBrief, onCheck }: {
  submission: RecordedHandoffSubmission;
  showBrief: boolean;
  onCheck?: () => void;
}) {
  const { language } = useZhiyuCopy();
  const copy = handoffCopy[language];
  const briefId = useId();
  const [openFailed, setOpenFailed] = useState(false);
  const { receipt, receiver, payload } = submission;
  const { resolvedWorkSessionRef, workSessionStatus } = receipt;
  const retired = !receipt.receiver?.displayName;
  const deferred = receipt.outcome === 'DEFERRED_BODY_OFFLINE';
  const queued = deferred && workSessionStatus === 'queued_body_offline';
  const status = retired ? copy.retired : !deferred ? copy.accepted
    : queued ? copy.queued : workSessionStatus === 'active' ? copy.active : copy.statusUnknown;
  const Icon = retired ? AlertTriangle : queued ? Clock : Info;

  const openSession = async () => {
    try {
      const result = await openDesktopIntent({ intent: { kind: 'open-work-session', workSessionRef: resolvedWorkSessionRef } });
      setOpenFailed(result.status !== 'accepted');
    } catch {
      setOpenFailed(true);
    }
  };

  return (
    <div
      role="status"
      data-testid="zhiyu-handoff-receipt"
      data-outcome={receipt.outcome}
      data-session-status={workSessionStatus}
      data-recipient-app-id={receiver.appId}
      className={`flex flex-col gap-1.5 rounded-xl px-3 py-2.5 text-xs ${queued || retired
        ? 'bg-[var(--nimi-status-warning-soft-bg)] text-[var(--nimi-status-warning-soft-text)]'
        : 'bg-[var(--nimi-status-info-soft-bg)] text-[var(--nimi-text-primary)]'}`}
    >
      <div className="flex items-start gap-2">
        <Icon size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>{status}</span>
      </div>
      <p className="break-words">{copy.originalRecipient} · {receiver.displayName} ({receiver.appId})</p>
      {showBrief ? (
        <div className="rounded-lg bg-[var(--nimi-surface-panel)] px-2.5 py-1.5 text-[11px]">
          <p className="font-medium">{deferred ? copy.queuedBrief : copy.acceptedBrief}</p>
          <pre
            id={briefId}
            data-testid={deferred ? 'zhiyu-handoff-inflight-brief' : 'zhiyu-handoff-accepted-brief'}
            className="mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap break-words"
          >
            {payload.handoffBriefText}
          </pre>
        </div>
      ) : null}
      {resolvedWorkSessionRef ? (
        <details data-testid="zhiyu-handoff-session-details" className="text-[11px] opacity-85">
          <summary className="cursor-pointer select-none">{copy.details}</summary>
          <p className="mt-1 font-mono break-all">{copy.sessionId} {resolvedWorkSessionRef}</p>
        </details>
      ) : null}
      {onCheck ? (
        <Button type="button" size="sm" tone="secondary" onClick={onCheck}>{copy.check}</Button>
      ) : null}
      {!retired && resolvedWorkSessionRef ? (
        <Button
          type="button"
          size="sm"
          tone="secondary"
          aria-describedby={showBrief ? briefId : undefined}
          onClick={() => void openSession()}
        >
          {copy.open} {receiver.displayName}
        </Button>
      ) : null}
      {openFailed && !retired ? <p role="alert">{copy.openFailed}</p> : null}
    </div>
  );
}

// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.harness-brief-handoff
export function ZhiyuWorkHandoffDialog({
  open,
  conversationAnchorId: scopeKey,
  signal,
  drafts,
  partnerName,
  agentHandle,
  currentDraft,
  recentTopicHints = EMPTY_TOPIC_HINTS,
  onClose,
}: ZhiyuWorkHandoffDialogProps) {
  const { language } = useZhiyuCopy();
  const copy = handoffCopy[language];
  const en = language === 'en';
  const [lookup, setSelection] = useState<
    'loading' | 'unavailable' | 'accessDenied' | { scopes: HandoffScopes; receiver?: ZhiyuHandoffReceiver; revision: number }
  >('loading');
  const [revision, refresh] = useState(0);
  // Refreshing the receiver is not closing the editor. Keep the original receipt
  // attached while the lookup is pending, but withhold actions until it completes.
  const handoffScopes = typeof lookup === 'object' ? lookup.scopes : null;
  const selection = typeof lookup === 'object' && lookup.revision !== revision ? 'loading' : lookup;
  const receiver = typeof selection === 'object' ? selection.receiver : undefined;
  useEffect(() => {
    setSelection('loading');
  }, [drafts, open, signal, scopeKey]);
  useEffect(() => {
    if (!open || !signal || signal.aborted) return;
    let current = true;
    const read = async () => {
      try {
        const result = await window.__nimiZhiyuWorkHandoff!.getSelectedReceiver(scopeKey);
        if (!current || signal.aborted) return;
        if ('error' in result) {
          delete drafts.verified;
          setSelection(result.error);
          return;
        }
        if (drafts.verified?.senderScopeRef !== result.senderScopeRef) {
          drafts.verified = { senderScopeRef: result.senderScopeRef, byConversation: new Map() };
        }
        const scopes = drafts.verified;
        if (result.draft && !scopes.byConversation.has(scopeKey)) {
          const restored = JSON.parse(result.draft);
          const entry = getOrCreateScopeEntry(scopes, scopeKey);
          entry.state = { ...entry.state, ...restored, initialized: true };
        }
        setSelection({ scopes, receiver: result.selected, revision });
      } catch {
        if (current && !signal.aborted) setSelection('unavailable');
      }
    };
    void read();
    return () => { current = false; };
  }, [drafts, open, revision, signal, scopeKey]);
  const [, setTick] = useState(0);
  const seedInputsRef = useRef({ partnerName, currentDraft, recentTopicHints, language });
  seedInputsRef.current = { partnerName, currentDraft, recentTopicHints, language };

  useEffect(() => {
    if (!open || !handoffScopes) return;
    const entry = getOrCreateScopeEntry(handoffScopes, scopeKey);
    const notify = () => setTick((t) => t + 1);
    entry.listeners.add(notify);
    return () => {
      entry.listeners.delete(notify);
      pruneScopeIfIdle(handoffScopes, scopeKey);
    };
  }, [handoffScopes, open, scopeKey]);

  useEffect(() => {
    if (!open || !handoffScopes) return;
    const seedInputs = seedInputsRef.current;
    updateScopeState(handoffScopes, scopeKey, (prev) => {
      if (prev.dialogOpen && prev.initialized) {
        return prev;
      }
      if (!shouldPreserveScopeOnOpen(prev)) {
        return {
          ...prev,
          ...buildSeededDraftFields(seedInputs),
          hasDraftEdits: false,
          reconfirmed: false,
          error: null,
          rejectedOutcome: null,
          acceptedSubmission: null,
          unconfirmedAttempt: null,
          dialogOpen: true,
        };
      }
      const nextAccepted = prev.acceptedSubmission && prev.acceptedSubmission.seenWhileOpen === false
        ? { ...prev.acceptedSubmission, seenWhileOpen: true }
        : prev.acceptedSubmission;
      return {
        ...prev,
        ...(prev.activeRequest?.signal.aborted && {
          activeRequest: null,
          unconfirmedAttempt: prev.activeRequest,
          error: { kind: 'unknown' as const },
        }),
        reconfirmed: false,
        acceptedSubmission: nextAccepted,
        dialogOpen: true,
      };
    });
    return () => {
      if (handoffScopes.byConversation.has(scopeKey)) {
        updateScopeState(handoffScopes, scopeKey, (prev) => (prev.dialogOpen ? { ...prev, dialogOpen: false } : prev));
      }
    };
  }, [handoffScopes, open, scopeKey]);

  const scopeState = handoffScopes?.byConversation.get(scopeKey)?.state ?? createEmptyScopeState();

  const {
    goal,
    points,
    extraNotes,
    briefLanguage,
    hasDraftEdits,
    reconfirmed,
    error,
    rejectedOutcome,
    activeRequest,
    inFlightSubmission,
    acceptedSubmission,
    unconfirmedAttempt,
  } = scopeState;

  const resetFreshDraft = () => {
    if (!handoffScopes) return;
    updateScopeState(handoffScopes, scopeKey, (prev) => ({
      ...prev,
      ...buildSeededDraftFields({ partnerName, currentDraft, recentTopicHints, language }),
      hasDraftEdits: false,
      reconfirmed: false,
      error: prev.unconfirmedAttempt ? prev.error : null,
      rejectedOutcome: null,
      acceptedSubmission: null,
    }));
  };

  const updateDraft = (
    nextGoal: string,
    nextPoints: readonly ZhiyuHandoffBriefPoint[],
    nextNotes: string,
  ) => {
    if (!handoffScopes) return;
    // Draft edits only affect the next selectable action; keep any submitted
    // unconfirmedAttempt bound to its original payload/requestId so temporary
    // edits reverted back to the submitted version still reuse the original ID.
    updateScopeState(handoffScopes, scopeKey, (prev) => ({
      ...prev,
      goal: nextGoal,
      points: nextPoints,
      extraNotes: nextNotes,
      hasDraftEdits: true,
      reconfirmed: false,
      rejectedOutcome: null,
    }));
  };

  const togglePoint = (id: string) => {
    const nextPoints = points.map((pt) => (pt.id === id ? { ...pt, selected: !pt.selected } : pt));
    updateDraft(goal, nextPoints, extraNotes);
  };

  const updatePointText = (id: string, text: string) => {
    const nextPoints = points.map((pt) => (pt.id === id ? { ...pt, text, edited: true } : pt));
    updateDraft(goal, nextPoints, extraNotes);
  };

  const removePoint = (id: string) => {
    const nextPoints = points.filter((pt) => pt.id !== id);
    updateDraft(goal, nextPoints, extraNotes);
  };

  const briefPreview = formatHandoffBriefPreview({ goal, points, extraNotes, briefLanguage });
  const briefCodePoints = countUnicodeCodePoints(briefPreview);
  const overBudget = briefCodePoints > MAX_HANDOFF_BRIEF_CHARS;
  const isSameAsActive = Boolean(activeRequest && briefPreview === activeRequest.payload.handoffBriefText);
  const isSameAsInFlight = Boolean(inFlightSubmission && briefPreview === inFlightSubmission.payload.handoffBriefText);
  const isSameAsAccepted = Boolean(acceptedSubmission
    && briefPreview === acceptedSubmission.payload.handoffBriefText
    && acceptedSubmission.payload.confirmedHandoffReceiverRef === receiver?.activitySourceRef);
  const isSameAsUnconfirmed = Boolean(
    unconfirmedAttempt && briefPreview === unconfirmedAttempt.payload.handoffBriefText,
  );
  const requiresReconfirmForNewSend = Boolean(
    (activeRequest || inFlightSubmission || acceptedSubmission || unconfirmedAttempt || error?.kind === 'receiverChanged')
    && briefPreview
    && !isSameAsActive
    && !isSameAsInFlight
    && !isSameAsAccepted
    && !isSameAsUnconfirmed,
  );

  const retry = isSameAsUnconfirmed ? unconfirmedAttempt : isSameAsInFlight ? inFlightSubmission : null;
  const handleSubmit = async (original: HandoffAttempt | null) => {
    const target = original?.receiver ?? receiver;
    if (!signal || signal.aborted || !handoffScopes || !target || !agentHandle) return;
    // Runtime may issue a new agent handle for the same verified conversation.
    // Neither the current draft nor today's Home selection changes a retry.
    let payload: ZhiyuHandoffSubmitPayload;
    try {
      payload = original ? { ...original.payload, agentHandle } : composeHandoffBriefPayload({
        language,
        briefLanguage,
        agentHandle,
        confirmedHandoffReceiverRef: target.activitySourceRef,
        goal,
        points,
        extraNotes,
      });
    } catch (err) {
      updateScopeState(handoffScopes, scopeKey, (prev) => ({
        ...prev,
        error: { kind: 'failed', detail: err instanceof Error ? err.message : undefined },
      }));
      return;
    }

    const attempt = { payload, receiver: target, signal };
    updateScopeState(handoffScopes, scopeKey, (prev) => ({
      ...prev,
      error: null,
      rejectedOutcome: null,
      activeRequest: attempt,
      reconfirmed: false,
      unconfirmedAttempt: null,
    }));
    // A closed dialog can still receive this response. A new attempt, revoked
    // sender or replacement window must never inherit a late result.
    const isCurrentAttempt = () => {
      const state = handoffScopes.byConversation.get(scopeKey)?.state;
      return drafts.verified === handoffScopes
        && (state?.activeRequest === attempt || state?.unconfirmedAttempt === attempt);
    };

    try {
      const res = await submitZhiyuWorkHandoff(payload, undefined, language);
      if (!isCurrentAttempt()) return;
      if ('error' in res) {
        if (res.error === 'accessDenied') {
          delete drafts.verified;
          setSelection('accessDenied');
          return;
        }
        updateScopeState(handoffScopes, scopeKey, (prev) => ({
          ...prev, activeRequest: null, unconfirmedAttempt: null, error: { kind: 'receiverChanged' }, reconfirmed: false,
        }));
        refresh(value => value + 1);
        return;
      }
      updateScopeState(handoffScopes, scopeKey, (prev) => {
        if (res.outcome === 'ACCEPTED') {
          const draftMatchesSubmitted = formatHandoffBriefPreview(prev) === payload.handoffBriefText;
          return {
            ...prev,
            activeRequest: null,
            acceptedSubmission: { payload, receiver: target, receipt: res, seenWhileOpen: prev.dialogOpen },
            inFlightSubmission: prev.inFlightSubmission && prev.inFlightSubmission.payload.requestId === payload.requestId
              ? null
              : prev.inFlightSubmission,
            unconfirmedAttempt: null,
            error: null,
            rejectedOutcome: null,
            hasDraftEdits: draftMatchesSubmitted ? false : prev.hasDraftEdits,
            reconfirmed: false,
          };
        }
        if (res.outcome === 'DEFERRED_BODY_OFFLINE') {
          return {
            ...prev,
            activeRequest: null,
            inFlightSubmission: { payload, receiver: target, receipt: res, seenWhileOpen: prev.dialogOpen },
            acceptedSubmission: prev.inFlightSubmission?.payload.requestId === payload.requestId ? prev.acceptedSubmission : null,
            unconfirmedAttempt: null,
            error: null,
            rejectedOutcome: null,
            reconfirmed: false,
          };
        }
        if (res.outcome === 'AMBIGUOUS_CANDIDATES') {
          return {
            ...prev,
            activeRequest: null,
            unconfirmedAttempt: null,
            rejectedOutcome: 'AMBIGUOUS_CANDIDATES',
            error: { kind: 'multiple' },
          };
        }
        return {
          ...prev,
          activeRequest: null,
          unconfirmedAttempt: { payload, receiver: target },
          rejectedOutcome: null,
          error: { kind: 'unknown' },
        };
      });
    } catch (err) {
      if (!isCurrentAttempt()) return;
      updateScopeState(handoffScopes, scopeKey, (prev) => ({
        ...prev,
        activeRequest: null,
        unconfirmedAttempt: { payload, receiver: target },
        rejectedOutcome: null,
        error: { kind: 'unknown', detail: err instanceof Error ? err.message : undefined },
      }));
    }
  };

  const submitDisabled = selection === 'loading' || !signal || signal.aborted || isSameAsActive
    || Boolean(retry && activeRequest)
    || (!receiver && !retry)
    || !agentHandle
    || overBudget
    || !briefPreview
    || isSameAsAccepted
    || (requiresReconfirmForNewSend && !reconfirmed);

  const submitLabel = isSameAsActive
    ? copy.submitting
    : isSameAsUnconfirmed
      ? copy.retry
      : isSameAsInFlight
        ? copy.check
        : requiresReconfirmForNewSend
          ? copy.sendNew
          : copy.send;

  const focusRingClassName = 'focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)] focus-visible:outline-offset-2';

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        data-testid="zhiyu-work-handoff-dialog"
        className="max-h-[85dvh] max-w-[min(32rem,calc(100vw-2rem))] overflow-hidden text-[var(--nimi-text-primary)]"
      >
        <DialogHeader className="flex items-center justify-between gap-2 px-5 pt-5 pb-3">
          <div className="flex min-w-0 items-center gap-2">
            <Briefcase size={17} aria-hidden="true" className="shrink-0 text-[var(--nimi-action-primary-bg)]" />
            <DialogTitle className="text-base font-semibold tracking-[-0.015em] text-[var(--nimi-text-primary)]">
              {copy.title}
            </DialogTitle>
          </div>
          <DialogDescription className="sr-only">
            {copy.description}
          </DialogDescription>
          <button
            type="button"
            aria-label={copy.close}
            onClick={onClose}
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--nimi-text-secondary)] transition-[background-color,color,transform] duration-[var(--nimi-motion-fast)] ease-[var(--nimi-motion-ease-standard)] hover:bg-[var(--nimi-action-ghost-hover)] hover:text-[var(--nimi-text-primary)] active:scale-[var(--nimi-motion-pressed-scale)] ${focusRingClassName}`}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </DialogHeader>

        <DialogBody className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-2">
          <div
            data-testid="zhiyu-handoff-recipient"
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-3 py-2 text-xs"
          >
            <span className="text-[var(--nimi-text-secondary)]">{copy.recipient}</span>
            <span className="min-w-0 flex-1 break-words text-end text-[var(--nimi-text-primary)]">
              {receiver ? (
                <>
                  <strong className="block">{receiver.displayName}</strong>
                  <bdi className="break-all">{receiver.appId}</bdi>
                </>
              ) : typeof selection === 'string' ? copy[selection] : copy.noReceiver}
            </span>
            {selection !== 'loading' ? (
              <Button type="button" size="sm" tone="ghost" onClick={() => {
                if (handoffScopes && reconfirmed) {
                  updateScopeState(handoffScopes, scopeKey, prev => ({ ...prev, reconfirmed: false }));
                }
                refresh(value => value + 1);
              }}>
                {copy.refresh}
              </Button>
            ) : null}
          </div>

          {handoffScopes && selection !== 'loading' ? <>
          {/* Zone 1: What WILL be sent to the selected receiver (editable & opt-in) */}
          <fieldset className="flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-[var(--nimi-text-primary)]">
                {copy.brief}
              </p>
              {(hasDraftEdits || inFlightSubmission || acceptedSubmission || unconfirmedAttempt) ? (
                <button
                  type="button"
                  data-testid="zhiyu-handoff-reset-draft"
                  onClick={resetFreshDraft}
                  className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] text-[var(--nimi-text-secondary)] hover:bg-[var(--nimi-action-ghost-hover)] ${focusRingClassName}`}
                >
                  {copy.reset}
                </button>
              ) : null}
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-[var(--nimi-text-secondary)]">{copy.goal}</span>
              <input
                type="text"
                data-testid="zhiyu-handoff-goal-input"
                value={goal}
                onChange={(e) => {
                  updateDraft(e.target.value, points, extraNotes);
                }}
                placeholder={copy.goalHint}
                className={`rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-2 text-sm text-[var(--nimi-text-primary)] ${focusRingClassName}`}
              />
            </label>

            {points.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-[var(--nimi-text-secondary)]">{copy.points}</span>
                {points.map((pt) => (
                  <div key={pt.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={pt.selected}
                      onChange={() => togglePoint(pt.id)}
                      aria-label={`${copy.include} ${pt.text}`}
                      className={`h-4 w-4 shrink-0 rounded ${focusRingClassName}`}
                    />
                    <input
                      type="text"
                      aria-label={`${copy.edit} ${pt.text}`}
                      value={pt.text}
                      onChange={(e) => updatePointText(pt.id, e.target.value)}
                      className={`flex-1 rounded-md border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-2 py-1 text-xs ${focusRingClassName}`}
                    />
                    <button
                      type="button"
                      aria-label={`${copy.remove} ${pt.text}`}
                      onClick={() => removePoint(pt.id)}
                      className={`rounded-md p-1 text-[var(--nimi-text-secondary)] hover:bg-[var(--nimi-action-ghost-hover)] ${focusRingClassName}`}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <label className="flex flex-col gap-1">
              <span className="text-[var(--nimi-text-secondary)]">{copy.notes}</span>
              <textarea
                rows={2}
                data-testid="zhiyu-handoff-notes-input"
                value={extraNotes}
                onChange={(e) => {
                  updateDraft(goal, points, e.target.value);
                }}
                placeholder={copy.notesHint}
                className={`rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-2 text-xs text-[var(--nimi-text-primary)] ${focusRingClassName}`}
              />
            </label>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[var(--nimi-text-secondary)]">
                <span>{copy.preview}</span>
                <span
                  data-testid="zhiyu-handoff-budget"
                  className={overBudget ? 'font-semibold text-[var(--nimi-status-danger-soft-text)]' : undefined}
                >
                  {briefCodePoints} / {MAX_HANDOFF_BRIEF_CHARS}
                </span>
              </div>
              <pre
                data-testid="zhiyu-handoff-preview"
                className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-2 text-xs text-[var(--nimi-text-primary)]"
              >
                {briefPreview || copy.empty}
              </pre>
              {overBudget ? (
                <p className="text-[var(--nimi-status-danger-soft-text)]">
                  {en ? `Shorten the brief to ${MAX_HANDOFF_BRIEF_CHARS} characters or fewer. Nothing is trimmed automatically.` : `已超出 ${MAX_HANDOFF_BRIEF_CHARS} 字上限，请精简草稿后再提交（不会自动截断）。`}
                </p>
              ) : null}
            </div>
          </fieldset>

          {/* Zone 2: What stays strictly inside Zhiyu */}
          <div
            data-testid="zhiyu-handoff-privacy-boundary"
            className="flex items-start gap-2 rounded-xl bg-[var(--nimi-status-info-soft-bg)] px-3 py-2.5 text-xs text-[var(--nimi-text-secondary)]"
          >
            <ShieldCheck size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--nimi-action-primary-bg)]" />
            <div>
              <p className="font-medium text-[var(--nimi-text-primary)]">{copy.privateTitle}</p>
              <p>{copy.privacy}</p>
            </div>
          </div>

          {activeRequest ? (
            <div
              role="status"
              data-testid="zhiyu-handoff-awaiting"
              data-request-id={activeRequest.payload.requestId}
              className="flex flex-col gap-1.5 rounded-xl bg-[var(--nimi-status-info-soft-bg)] px-3 py-2.5 text-xs text-[var(--nimi-text-primary)]"
            >
              <div className="flex items-start gap-2">
                <Clock size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
                <span>
                  {copy.pending} {activeRequest.receiver.displayName} ({activeRequest.receiver.appId})
                </span>
              </div>
              <div className="rounded-lg bg-[var(--nimi-surface-panel)] px-2.5 py-1.5 text-[11px]">
                <p className="font-medium">{copy.pendingBrief}</p>
                <pre data-testid="zhiyu-handoff-awaiting-brief" className="mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap break-words">
                  {activeRequest.payload.handoffBriefText}
                </pre>
              </div>
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              data-testid="zhiyu-handoff-error"
              data-outcome={rejectedOutcome ?? (error.kind === 'receiverChanged' ? 'RECEIVER_CHANGED' : 'UNCONFIRMED')}
              className="flex items-center gap-2 rounded-xl bg-[var(--nimi-status-danger-soft-bg)] px-3 py-2 text-xs text-[var(--nimi-status-danger-soft-text)]"
            >
              <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />
              <div className="min-w-0 break-words">
                {copy[error.kind]}
                {error.kind === 'failed' ? <p>{error.detail}</p> : error.detail ? (
                  <details><summary>{copy.technical}</summary>{error.detail}</details>
                ) : null}
              </div>
            </div>
          ) : null}

          {unconfirmedAttempt && unconfirmedAttempt.payload.requestId !== inFlightSubmission?.payload.requestId ? (
            <div className="rounded-xl bg-[var(--nimi-surface-panel)] px-3 py-2 text-xs">
              <p className="break-words">{copy.originalRecipient} · {unconfirmedAttempt.receiver.displayName} ({unconfirmedAttempt.receiver.appId})</p>
              {!isSameAsUnconfirmed ? <>
                <pre className="my-1 max-h-20 overflow-y-auto whitespace-pre-wrap break-words">
                  {unconfirmedAttempt.payload.handoffBriefText}
                </pre>
                <Button type="button" size="sm" tone="secondary" onClick={() => void handleSubmit(unconfirmedAttempt)}>
                  {copy.retry}
                </Button>
              </> : null}
            </div>
          ) : null}

          {inFlightSubmission ? (
            <HandoffReceipt
              key={inFlightSubmission.payload.requestId}
              submission={inFlightSubmission}
              showBrief
              onCheck={!isSameAsInFlight && !activeRequest && !unconfirmedAttempt
                ? () => void handleSubmit(inFlightSubmission) : undefined}
            />
          ) : null}
          {acceptedSubmission ? (
            <HandoffReceipt
              key={acceptedSubmission.payload.requestId}
              submission={acceptedSubmission}
              showBrief={Boolean(inFlightSubmission) || !isSameAsAccepted}
            />
          ) : null}

          {requiresReconfirmForNewSend && receiver ? (
            <label
              data-testid="zhiyu-handoff-reconfirm"
              className="flex items-start gap-2 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-3 py-2.5 text-xs text-[var(--nimi-text-primary)]"
            >
              <input
                type="checkbox"
                data-testid="zhiyu-handoff-reconfirm-checkbox"
                checked={reconfirmed}
                onChange={(e) => updateScopeState(handoffScopes, scopeKey, (prev) => ({ ...prev, reconfirmed: e.target.checked }))}
                className={`mt-0.5 ${focusRingClassName}`}
              />
              <span>
                {error?.kind === 'receiverChanged' ? copy.confirmRecipient : copy.newTask}
                {' '}{inFlightSubmission?.receipt.receiver?.displayName && inFlightSubmission.receipt.workSessionStatus === 'queued_body_offline' ? copy.queuedWarning : activeRequest ? copy.pendingWarning
                  : unconfirmedAttempt ? copy.unknownWarning : copy.separate}
              </span>
            </label>
          ) : null}
          </> : null}
        </DialogBody>

        <DialogFooter className="flex flex-wrap items-center justify-end gap-2 px-5 pt-3 pb-5">
          <Button
            type="button"
            tone="ghost"
            size="sm"
            onClick={onClose}
            className="hover:bg-[var(--nimi-action-ghost-hover)]"
          >
            {acceptedSubmission || inFlightSubmission ? copy.done : copy.cancel}
          </Button>
          <Button
            type="button"
            tone="primary"
            size="sm"
            disabled={submitDisabled}
            loading={isSameAsActive}
            data-testid="zhiyu-handoff-submit"
            onClick={() => void handleSubmit(retry)}
          >
            {submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
