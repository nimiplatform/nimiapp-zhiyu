// Submit only the user-confirmed brief through the authenticated Zhiyu session.
// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.harness-brief-handoff
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { NimiLocalAppAgentSessionClient } from '@nimiplatform/sdk/app';
import type { NimiElectronLocalAppHostError } from '@nimiplatform/kit/shell/electron/main';
import type { ZhiyuHandoffSubmitPayload, ZhiyuHandoffSubmitResult, ZhiyuWorkHandoffBridge } from '../src/renderer/work-handoff.js';

export const ZHIYU_WORK_HANDOFF_SUBMIT_CHANNEL = 'nimi:zhiyu:work-handoff:submit';
export const ZHIYU_WORK_HANDOFF_RECEIVER_CHANNEL = 'nimi:zhiyu:work-handoff:selected-receiver';
export const ZHIYU_WORK_HANDOFF_DRAFT_CHANNEL = 'nimi:zhiyu:work-handoff:draft';

const ZHIYU_HANDOFF_ALLOWED_KEYS = new Set(['agentHandle', 'requestId', 'text', 'handoffBriefText', 'confirmedHandoffReceiverRef']);
const DISALLOWED_TEXT_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u;
const MAX_HANDOFF_BRIEF_CODE_POINTS = 4000;
const MAX_HANDOFF_TEXT_CODE_POINTS = 2000;

function countUnicodeCodePoints(value: string): number {
  return Array.from(value).length;
}

function sliceUnicodeCodePoints(value: string, maxCodePoints: number): string {
  return Array.from(value).slice(0, maxCodePoints).join('');
}

function classifyRefusal(error: NimiElectronLocalAppHostError) {
  switch (error.runtimeReasonCode ?? error.reasonCode) {
    case 'AGENT_SESSION_CONFLICT':
    case 'agent-session-conflict':
      return { error: 'receiverChanged' } as const;
    case 'LOCAL_APP_ACCESS_DENIED':
    case 'LOCAL_APP_ACCOUNT_CHANGED':
    case 'LOCAL_APP_SESSION_REVOKED':
    case 'APP_SCOPE_FORBIDDEN':
    case 'local-app-access-denied':
    case 'account-changed':
    case 'revoked':
      return { error: 'accessDenied' } as const;
  }
  throw error;
}

function normalizeRouteOutcome(raw: unknown): ZhiyuHandoffSubmitResult['outcome'] {
  if (raw === 1 || raw === 'ROUTE_AND_SUBMIT_OUTCOME_ACCEPTED' || raw === 'ACCEPTED') {
    return 'ACCEPTED';
  }
  if (raw === 2 || raw === 'ROUTE_AND_SUBMIT_OUTCOME_AMBIGUOUS_CANDIDATES' || raw === 'AMBIGUOUS_CANDIDATES') {
    return 'AMBIGUOUS_CANDIDATES';
  }
  if (raw === 3 || raw === 'ROUTE_AND_SUBMIT_OUTCOME_DEFERRED_BODY_OFFLINE' || raw === 'DEFERRED_BODY_OFFLINE') {
    return 'DEFERRED_BODY_OFFLINE';
  }
  return 'UNSPECIFIED';
}

export function validateZhiyuHandoffBriefPayload(rawPayload: unknown): ZhiyuHandoffSubmitPayload {
  const record = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
    ? rawPayload as Record<string, unknown>
    : null;
  const keys = record ? Object.keys(record) : [];
  if (
    !record
    || keys.length !== ZHIYU_HANDOFF_ALLOWED_KEYS.size
    || keys.some((key) => !ZHIYU_HANDOFF_ALLOWED_KEYS.has(key))
    || typeof record.agentHandle !== 'string'
    || typeof record.requestId !== 'string'
    || typeof record.text !== 'string'
    || typeof record.handoffBriefText !== 'string'
    || typeof record.confirmedHandoffReceiverRef !== 'string'
  ) {
    throw new Error('zhiyu-handoff-invalid-brief');
  }
  const agentHandle = record.agentHandle.trim();
  const requestId = record.requestId.trim();
  const text = record.text.trim();
  const handoffBriefText = record.handoffBriefText.trim();
  const { confirmedHandoffReceiverRef } = record;
  if (
    !agentHandle || agentHandle.length > 256 || /[\x00-\x1f\x7f]/u.test(agentHandle)
    || !requestId || requestId.length > 128 || /[\x00-\x1f\x7f]/u.test(requestId)
    || !confirmedHandoffReceiverRef || /[\s\x00-\x1f\x7f]/u.test(confirmedHandoffReceiverRef)
    || countUnicodeCodePoints(text) > MAX_HANDOFF_TEXT_CODE_POINTS || DISALLOWED_TEXT_CONTROL_RE.test(text)
    || !handoffBriefText || countUnicodeCodePoints(handoffBriefText) > MAX_HANDOFF_BRIEF_CODE_POINTS || DISALLOWED_TEXT_CONTROL_RE.test(handoffBriefText)
  ) {
    throw new Error('zhiyu-handoff-invalid-brief');
  }
  return { agentHandle, requestId, text, handoffBriefText, confirmedHandoffReceiverRef };
}

export function registerZhiyuWorkHandoffIpc(input: {
  readonly ipcMain: Pick<IpcMain, 'handle' | 'removeHandler' | 'on' | 'removeListener'>;
  readonly authorizeSender: (event: IpcMainInvokeEvent) => boolean;
  readonly getAgentSessionClient: () => NimiLocalAppAgentSessionClient | undefined;
}) {
  // The native host destroys the entire window on a passive session interruption.
  // Keep only opaque editor state in process memory, never a client or a grant.
  let editor: { senderScopeRef: string; windowId: number | null; drafts: Map<string, string> } | undefined;
  let expiry: NodeJS.Timeout | undefined;
  function invalidate(cause?: { reasonCode: string; retryable: boolean }) {
    if (editor && cause?.reasonCode === 'runtime-service-unavailable' && cause.retryable) {
      if (editor.windowId === null) return;
      editor.windowId = null;
      expiry = setTimeout(() => { editor = undefined; }, 5 * 60_000);
      expiry.unref();
    } else {
      clearTimeout(expiry);
      editor = undefined;
    }
  }
  function saveDraft(event: IpcMainInvokeEvent, sender: unknown, anchor: unknown, draft: unknown) {
    if (!input.authorizeSender(event) || !editor || editor.windowId !== event.sender.id || editor.senderScopeRef !== sender) return;
    if (anchor === null && draft === null) return invalidate();
    if (typeof anchor !== 'string' || !anchor) return;
    if (draft === null) editor.drafts.delete(anchor);
    else if (typeof draft === 'string') editor.drafts.set(anchor, draft);
  }
  input.ipcMain.on(ZHIYU_WORK_HANDOFF_DRAFT_CHANNEL, saveDraft);
  function authorizedClient(event: IpcMainInvokeEvent) {
    if (!input.authorizeSender(event)) {
      throw new Error('zhiyu-handoff-sender-unauthorized');
    }
    const client = input.getAgentSessionClient();
    if (!client) {
      throw new Error('zhiyu-host-not-ready');
    }
    return client;
  }
  input.ipcMain.handle(ZHIYU_WORK_HANDOFF_RECEIVER_CHANNEL, async (event, anchor: unknown): ReturnType<ZhiyuWorkHandoffBridge['getSelectedReceiver']> => {
    const projection = await authorizedClient(event).getSelectedPcWorkHandoffReceiver({}).catch(classifyRefusal);
    if (!input.authorizeSender(event)) throw new Error('zhiyu-handoff-sender-unauthorized');
    if ('error' in projection) {
      if (projection.error === 'accessDenied') {
        invalidate();
        return projection;
      }
      throw new Error('zhiyu-handoff-invalid-receiver');
    }
    const { senderScopeRef, selected } = projection;
    if (!senderScopeRef.trim() || typeof anchor !== 'string' || !anchor) throw new Error('zhiyu-handoff-invalid-sender');
    clearTimeout(expiry);
    if (editor?.senderScopeRef !== senderScopeRef || (editor.windowId !== null && editor.windowId !== event.sender.id)) {
      editor = { senderScopeRef, windowId: event.sender.id, drafts: new Map() };
    }
    editor.windowId = event.sender.id;
    const draft = editor.drafts.get(anchor);
    const binding = { senderScopeRef, ...(draft && { draft }) };
    if (!selected) return binding;
    const { appId, displayName, activitySourceRef } = selected;
    if (!appId.trim() || !displayName.trim() || !activitySourceRef.trim()) {
      throw new Error('zhiyu-handoff-invalid-receiver');
    }
    return { ...binding, selected: { appId, displayName, activitySourceRef } };
  });
  input.ipcMain.handle(ZHIYU_WORK_HANDOFF_SUBMIT_CHANNEL, async (event, rawPayload: unknown): ReturnType<ZhiyuWorkHandoffBridge['submit']> => {
    const client = authorizedClient(event);
    const brief = validateZhiyuHandoffBriefPayload(rawPayload);
    const res = await client.routeAndSubmitInput({
      agentHandle: brief.agentHandle,
      requestId: brief.requestId,
      text: brief.text || sliceUnicodeCodePoints(brief.handoffBriefText, 200),
      explicitWorkSessionRef: '',
      entrySurface: 'pc_work_handoff',
      workspaceRoot: '',
      workspaceWritable: false,
      attachmentPaths: [],
      cardSourceSessionRef: '',
      cardSourceMaxSeq: '0',
      handoffBriefText: brief.handoffBriefText,
      confirmedHandoffReceiverRef: brief.confirmedHandoffReceiverRef,
      replyToMessageRef: '',
      delegationObjectId: '',
      selectedCandidateRef: '',
      trustTierHint: 'trusted',
    }).catch(classifyRefusal);
    if ('error' in res) {
      if (res.error === 'accessDenied' && editor?.windowId === event.sender.id) invalidate();
      return res;
    }
    const outcome = normalizeRouteOutcome(res.outcome);
    if ((outcome === 'ACCEPTED' || outcome === 'DEFERRED_BODY_OFFLINE')
      && (!res.handoffReceiver?.appId
        || res.handoffReceiver.activitySourceRef !== brief.confirmedHandoffReceiverRef)) {
      throw new Error('zhiyu-handoff-unverified-receipt');
    }
    return {
      outcome,
      ...(res.handoffReceiver && { receiver: { appId: res.handoffReceiver.appId, displayName: res.handoffReceiver.displayName } }),
      resolvedWorkSessionRef: res.resolvedWorkSessionRef,
      workSessionStatus: res.workSessionRecord?.status,
      sessionKind: res.sessionKind,
      ownerBodyKind: res.ownerBodyKind,
      routeReason: res.routeReason,
      deduplicated: res.deduplicated,
    };
  });

  return {
    invalidate,
    dispose() {
      invalidate();
      input.ipcMain.removeListener(ZHIYU_WORK_HANDOFF_DRAFT_CHANNEL, saveDraft);
      input.ipcMain.removeHandler(ZHIYU_WORK_HANDOFF_RECEIVER_CHANNEL);
      input.ipcMain.removeHandler(ZHIYU_WORK_HANDOFF_SUBMIT_CHANNEL);
    },
  };
}
