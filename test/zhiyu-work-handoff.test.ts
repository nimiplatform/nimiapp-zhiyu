import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

const receiver = { appId: 'example.notes', displayName: 'Notes Desk' };
const selected = { ...receiver, activitySourceRef: 'notes-source' };
const getSelectedReceiver = async () => ({ senderScopeRef: 'sender', selected });
import test, { after, before } from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import {
  buildEditableHandoffBriefDraft,
  composeHandoffBriefPayload,
  countUnicodeCodePoints,
  formatHandoffBriefPreview,
  hasZhiyuWorkHandoffBridge,
  MAX_HANDOFF_BRIEF_CHARS,
  MAX_HANDOFF_TEXT_CHARS,
  submitZhiyuWorkHandoff,
} from '../src/shell/agent-chat/zhiyu-work-handoff';
import type { ZhiyuHandoffSubmitPayload, ZhiyuHandoffSubmitResult, ZhiyuWorkHandoffBridge } from '../src/renderer/work-handoff.js';
import type { ZhiyuHandoffDrafts } from '../src/shell/agent-chat/ZhiyuWorkHandoffDialog.js';
import {
  registerZhiyuWorkHandoffIpc,
  validateZhiyuHandoffBriefPayload,
  ZHIYU_WORK_HANDOFF_SUBMIT_CHANNEL,
  ZHIYU_WORK_HANDOFF_DRAFT_CHANNEL,
  ZHIYU_WORK_HANDOFF_RECEIVER_CHANNEL,
} from '../src-electron/work-handoff-ipc';

function createHandoffIpc() {
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  const ipcMain = Object.assign(new EventEmitter(), {
    handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>) {
      handlers.set(channel, listener);
    },
    removeHandler(channel: string) { handlers.delete(channel); },
  });
  return { handlers, ipcMain };
}

test('C1 editable handoff brief emits strict 5-key DTO, includes only user-checked points, and never leaks raw companion transcript', async () => {
  const draft = buildEditableHandoffBriefDraft({
    partnerName: '小满',
    currentDraft: '把五一出行计划整理成桌面文档',
    recentTopicHints: ['日期：5月1日-5月4日', '预算：5000元以内', '私密情绪吐槽（不带出）'],
  });
  assert.equal(draft.partnerName, '小满');
  assert.equal(draft.goal, '把五一出行计划整理成桌面文档');
  assert.equal(draft.points.length, 3);
  assert.ok(draft.points.every(point => !point.selected));
  assert.match(draft.stayedInZhiyuNotice, /保留在织羽/);

  // The user explicitly selects two points and edits the second.
  const editedPoints = draft.points.map((pt, idx) =>
    idx === 2 ? pt : { ...pt, selected: true, text: idx === 1 ? '预算：4500元含机票' : pt.text },
  );

  const payload = composeHandoffBriefPayload({
    confirmedHandoffReceiverRef: selected.activitySourceRef,
    agentHandle: 'agent_ref_xiaoman',
    goal: draft.goal,
    points: editedPoints,
    extraNotes: '输出为 Markdown 表格',
    requestId: 'req-zhiyu-handoff-1',
  });

  // The native host accepts only the confirmed receiver and the four brief fields.
  assert.deepEqual(Object.keys(payload).sort(), ['agentHandle', 'confirmedHandoffReceiverRef', 'handoffBriefText', 'requestId', 'text']);
  assert.equal(payload.requestId, 'req-zhiyu-handoff-1');
  assert.match(payload.handoffBriefText, /把五一出行计划整理成桌面文档/);
  assert.match(payload.handoffBriefText, /预算：4500元含机票/);
  assert.match(payload.handoffBriefText, /输出为 Markdown 表格/);
  assert.doesNotMatch(payload.handoffBriefText, /私密情绪吐槽/);

  let received: ZhiyuHandoffSubmitPayload | null = null;
  const result = await submitZhiyuWorkHandoff(payload, {
    saveDraft() {},
    getSelectedReceiver,
    async submit(submitted) {
      received = submitted;
      return {
        outcome: 'ACCEPTED',
        receiver,
        resolvedWorkSessionRef: 'ws_pc_travel_1',
        sessionKind: 'pc_work',
        ownerBodyKind: 'os.pc.workspace',
        routeReason: 'explicit_zhiyu_handoff',
        deduplicated: false,
      };
    },
  });
  assert.deepEqual(received, payload);
  assert.equal(result.outcome, 'ACCEPTED');
  assert.equal(result.resolvedWorkSessionRef, 'ws_pc_travel_1');
  assert.equal(result.ownerBodyKind, 'os.pc.workspace');
});

test('C1 shared Zhiyu handoff IPC enforces strict DTO, sender authorization, and honest DEFERRED_BODY_OFFLINE outcome', async () => {
  const { handlers, ipcMain } = createHandoffIpc();
  let authorized = true;
  let failure: Error | undefined;
  let receiverRef = selected.activitySourceRef;
  let status = 'queued_body_offline';
  let capturedRequest: Record<string, unknown> | null = null;

  const reg = registerZhiyuWorkHandoffIpc({
    ipcMain,
    authorizeSender: () => authorized,
    getAgentSessionClient: () => ({
      async getSelectedPcWorkHandoffReceiver(request: unknown) {
        assert.deepEqual(request, {});
        if (failure) throw failure;
        return {
          senderScopeRef: 'sender',
          selected: { ...receiver, activitySourceRef: receiverRef, launchSelector: Uint8Array.of(17) },
        };
      },
      async routeAndSubmitInput(req: Record<string, unknown>) {
        capturedRequest = req;
        if (failure) throw failure;
        return {
          outcome: 3, // ROUTE_AND_SUBMIT_OUTCOME_DEFERRED_BODY_OFFLINE
          handoffReceiver: { ...receiver, activitySourceRef: receiverRef, launchSelector: Uint8Array.of(17) },
          workSessionRecord: { status },
          resolvedWorkSessionRef: 'ws_deferred_1',
          sessionKind: 'pc_work',
          ownerBodyKind: 'os.pc.workspace',
          routeReason: 'body_offline_queued',
          deduplicated: false,
        };
      },
    } as never),
  });

  const handler = handlers.get(ZHIYU_WORK_HANDOFF_SUBMIT_CHANNEL);
  assert.ok(handler, 'expected handoff IPC handler registration');
  const event = { sender: { id: 1 } };
  const read = handlers.get(ZHIYU_WORK_HANDOFF_RECEIVER_CHANNEL)!;
  assert.deepEqual(await read(event, 'conversation'), await getSelectedReceiver());
  assert.equal(capturedRequest, null);
  receiverRef = '';
  await assert.rejects(() => read(event, 'conversation'), /invalid-receiver/);
  receiverRef = selected.activitySourceRef;

  // Strict 5-key payload succeeds end-to-end and surfaces honest DEFERRED_BODY_OFFLINE outcome.
  const payload = composeHandoffBriefPayload({
    confirmedHandoffReceiverRef: selected.activitySourceRef,
    agentHandle: 'agent_ref_xiaoman',
    goal: '整理资料',
    points: [],
    requestId: 'req-zhiyu-ipc-1',
  });
  const res = await handler(event, payload) as Record<string, unknown>;
  assert.equal(res.outcome, 'DEFERRED_BODY_OFFLINE');
  assert.equal(res.workSessionStatus, 'queued_body_offline');
  assert.deepEqual(res.receiver, receiver);
  assert.equal(capturedRequest?.confirmedHandoffReceiverRef, selected.activitySourceRef);
  status = 'active';
  const replay = await handler(event, payload) as Record<string, unknown>;
  assert.equal(replay.outcome, 'DEFERRED_BODY_OFFLINE');
  assert.equal(replay.workSessionStatus, 'active');
  receiverRef = 'other';
  await assert.rejects(() => handler(event, payload), /unverified-receipt/);
  failure = Object.assign(new Error(), { runtimeReasonCode: 'AGENT_SESSION_CONFLICT' });
  assert.deepEqual(await handler(event, payload), { error: 'receiverChanged' });
  failure = Object.assign(new Error(), { runtimeReasonCode: 'LOCAL_APP_ACCESS_DENIED' });
  assert.deepEqual(await read(event, 'conversation'), { error: 'accessDenied' });
  assert.deepEqual(await handler(event, payload), { error: 'accessDenied' });
  failure = new Error('transport');
  await assert.rejects(() => handler(event, payload), /transport/);
  assert.equal(res.resolvedWorkSessionRef, 'ws_deferred_1');
  assert.equal(capturedRequest?.entrySurface, 'pc_work_handoff');
  assert.equal(capturedRequest?.trustTierHint, 'trusted');

  // Extra fields, missing keys, non-string values, & control characters are rejected fail-closed.
  for (const ref of [undefined, '', ' ', 'a\u0007']) {
    assert.throws(() => validateZhiyuHandoffBriefPayload({ ...payload, confirmedHandoffReceiverRef: ref }), /invalid-brief/);
  }
  assert.throws(
    () => validateZhiyuHandoffBriefPayload({ ...payload, entrySurface: 'forged' }),
    /zhiyu-handoff-invalid-brief/,
  );
  assert.throws(
    () => validateZhiyuHandoffBriefPayload({
      confirmedHandoffReceiverRef: selected.activitySourceRef,
      agentHandle: payload.agentHandle,
      requestId: payload.requestId,
      handoffBriefText: payload.handoffBriefText,
    }),
    /zhiyu-handoff-invalid-brief/,
  );
  assert.throws(
    () => validateZhiyuHandoffBriefPayload({ ...payload, text: 123 }),
    /zhiyu-handoff-invalid-brief/,
  );
  assert.throws(
    () => validateZhiyuHandoffBriefPayload({ ...payload, handoffBriefText: 'bad\u0007bell' }),
    /zhiyu-handoff-invalid-brief/,
  );

  // Unauthorized sender is rejected fail-closed.
  authorized = false;
  await assert.rejects(() => read(event, 'conversation'), /zhiyu-handoff-sender-unauthorized/);
  await assert.rejects(() => handler(event, payload), /zhiyu-handoff-sender-unauthorized/);

  reg.dispose();
  assert.equal(ipcMain.listenerCount(ZHIYU_WORK_HANDOFF_DRAFT_CHANNEL), 0);
  assert.equal(handlers.has(ZHIYU_WORK_HANDOFF_RECEIVER_CHANNEL), false);
  assert.equal(handlers.has(ZHIYU_WORK_HANDOFF_SUBMIT_CHANNEL), false);
});

test('Only the current authorized window can save a brief and repeated disconnects do not extend recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { handlers, ipcMain } = createHandoffIpc();
  const reg = registerZhiyuWorkHandoffIpc({
    ipcMain,
    authorizeSender: () => true,
    getAgentSessionClient: () => ({ getSelectedPcWorkHandoffReceiver: getSelectedReceiver }) as never,
  });
  const read = handlers.get(ZHIYU_WORK_HANDOFF_RECEIVER_CHANNEL)!;
  const old = { sender: { id: 1 } };
  const current = { sender: { id: 2 } };
  const technical = { reasonCode: 'runtime-service-unavailable', retryable: true };
  try {
    const binding = await getSelectedReceiver();
    await read(old, 'anchor');
    ipcMain.emit(ZHIYU_WORK_HANDOFF_DRAFT_CHANNEL, old, 'sender', 'anchor', 'original');
    reg.invalidate(technical);
    ipcMain.emit(ZHIYU_WORK_HANDOFF_DRAFT_CHANNEL, old, 'sender', 'anchor', 'late');
    assert.deepEqual(await read(current, 'other'), binding);
    assert.deepEqual(await read(current, 'anchor'), { ...binding, draft: 'original' });
    reg.invalidate(technical);
    t.mock.timers.tick(240_000);
    reg.invalidate(technical);
    t.mock.timers.tick(60_001);
    assert.deepEqual(await read(current, 'anchor'), binding);
  } finally {
    reg.dispose();
    t.mock.timers.reset();
  }
});

test('C1 editable handoff brief fails closed on empty brief, over-budget brief without truncation, or missing host bridge', async () => {
  assert.equal(hasZhiyuWorkHandoffBridge(null), false);
  assert.equal(
    hasZhiyuWorkHandoffBridge({ saveDraft() {}, getSelectedReceiver, submit: async () => ({ outcome: 'ACCEPTED', receiver, resolvedWorkSessionRef: 'ws_1', sessionKind: 'pc_work', ownerBodyKind: 'os.pc.workspace', routeReason: 'ok', deduplicated: false }) }),
    true,
  );

  assert.throws(
    () => composeHandoffBriefPayload({ confirmedHandoffReceiverRef: selected.activitySourceRef, agentHandle: 'agent_ref_1', goal: '   ', points: [], extraNotes: '' }),
    /请填写/,
  );
  const oversizedNotes = '超'.repeat(MAX_HANDOFF_BRIEF_CHARS);
  const preview = formatHandoffBriefPreview({
    goal: '整理机密会议纪要',
    points: [],
    extraNotes: oversizedNotes,
  });
  assert.ok(preview.length > MAX_HANDOFF_BRIEF_CHARS);
  assert.throws(
    () => composeHandoffBriefPayload({
      confirmedHandoffReceiverRef: selected.activitySourceRef,
      agentHandle: 'agent_ref_1',
      goal: '整理机密会议纪要',
      points: [],
      extraNotes: oversizedNotes,
    }),
    /超过/,
  );

  const valid = composeHandoffBriefPayload({
    confirmedHandoffReceiverRef: selected.activitySourceRef,
    agentHandle: 'agent_ref_1',
    goal: '整理周报',
    points: [],
  });
  await assert.rejects(() => submitZhiyuWorkHandoff(valid), /本机任务移交服务/);
  await assert.rejects(() => submitZhiyuWorkHandoff(valid, undefined, 'en'), /work handoff service.*Nimi Home/);
});

test('C1 handoff brief and text limits count Unicode code points consistently across renderer and IPC and truncate without splitting surrogate pairs', async () => {
  // Draft truncation must preserve surrogate pairs (supplementary-plane emoji & CJK Ext-B).
  const supplementaryDraft = '😀'.repeat(305);
  const supplementaryHint = '𠀀'.repeat(145);
  const draft = buildEditableHandoffBriefDraft({
    partnerName: '小满',
    currentDraft: supplementaryDraft,
    recentTopicHints: [supplementaryHint],
  });
  assert.equal(countUnicodeCodePoints(draft.goal), 300);
  assert.equal(draft.goal.isWellFormed(), true);
  assert.equal(countUnicodeCodePoints(draft.points[0]!.text), 140);
  assert.equal(draft.points[0]!.text.isWellFormed(), true);

  // Brief boundary tests (3999 / 4000 / 4001) for both BMP and supplementary-plane characters.
  const prefixLen = countUnicodeCodePoints(formatHandoffBriefPreview({ goal: 'A', points: [], extraNotes: 'X' })) - 1;

  for (const unit of ['字', '😀', '𠀀']) {
    for (const total of [MAX_HANDOFF_BRIEF_CHARS - 1, MAX_HANDOFF_BRIEF_CHARS]) {
      const notes = unit.repeat(total - prefixLen);
      const payload = composeHandoffBriefPayload({
        confirmedHandoffReceiverRef: selected.activitySourceRef,
        agentHandle: 'agent_ref_unicode',
        goal: 'A',
        points: [],
        extraNotes: notes,
        requestId: `req-brief-${total}`,
      });
      assert.equal(countUnicodeCodePoints(payload.handoffBriefText), total);
      const validated = validateZhiyuHandoffBriefPayload(payload);
      assert.equal(validated.handoffBriefText, payload.handoffBriefText);
    }

    const overNotes = unit.repeat(MAX_HANDOFF_BRIEF_CHARS + 1 - prefixLen);
    assert.throws(
      () => composeHandoffBriefPayload({
        confirmedHandoffReceiverRef: selected.activitySourceRef,
        agentHandle: 'agent_ref_unicode',
        goal: 'A',
        points: [],
        extraNotes: overNotes,
      }),
      /超过 4000 字上限（当前 4001 字）/,
    );
    const overPreview = formatHandoffBriefPreview({ goal: 'A', points: [], extraNotes: overNotes });
    assert.throws(
      () => validateZhiyuHandoffBriefPayload({
        confirmedHandoffReceiverRef: selected.activitySourceRef,
        agentHandle: 'agent_ref_unicode',
        requestId: 'req-over-brief',
        text: 'A',
        handoffBriefText: overPreview,
      }),
      /zhiyu-handoff-invalid-brief/,
    );
  }

  // Primary text boundary tests (1999 / 2000 / 2001) with supplementary-plane characters (4000 UTF-16 units for 2000 😀).
  for (const total of [MAX_HANDOFF_TEXT_CHARS - 1, MAX_HANDOFF_TEXT_CHARS]) {
    const goal = '😀'.repeat(total);
    const payload = composeHandoffBriefPayload({
      confirmedHandoffReceiverRef: selected.activitySourceRef,
      agentHandle: 'agent_ref_unicode',
      goal,
      points: [],
      requestId: `req-text-${total}`,
    });
    assert.equal(countUnicodeCodePoints(payload.text), total);
    assert.equal(validateZhiyuHandoffBriefPayload(payload).text, goal);
  }
  const overGoal = '😀'.repeat(MAX_HANDOFF_TEXT_CHARS + 1);
  assert.throws(
    () => composeHandoffBriefPayload({
      confirmedHandoffReceiverRef: selected.activitySourceRef,
      agentHandle: 'agent_ref_unicode',
      goal: overGoal,
      points: [],
    }),
    /超过 2000 字上限（当前 2001 字）/,
  );
  assert.throws(
    () => validateZhiyuHandoffBriefPayload({
      confirmedHandoffReceiverRef: selected.activitySourceRef,
      agentHandle: 'agent_ref_unicode',
      requestId: 'req-over-text',
      text: overGoal,
      handoffBriefText: '任务目标：ok',
    }),
    /zhiyu-handoff-invalid-brief/,
  );

  // IPC fallback text derivation (when rawPayload.text is empty) must slice 200 Unicode code points without splitting surrogates.
  const { handlers, ipcMain } = createHandoffIpc();
  let forwardedText = '';
  const reg = registerZhiyuWorkHandoffIpc({
    ipcMain,
    authorizeSender: () => true,
    getAgentSessionClient: () => ({
      async routeAndSubmitInput(req: Record<string, unknown>) {
        forwardedText = String(req.text ?? '');
        return {
          outcome: 1,
          handoffReceiver: { ...receiver, activitySourceRef: 'notes-source', launchSelector: Uint8Array.of(17) },
          resolvedWorkSessionRef: 'ws_unicode_1',
          sessionKind: 'pc_work',
          ownerBodyKind: 'os.pc.workspace',
          routeReason: 'ok',
          deduplicated: false,
        };
      },
    } as never),
  });
  try {
    await handlers.get(ZHIYU_WORK_HANDOFF_SUBMIT_CHANNEL)!({}, {
      confirmedHandoffReceiverRef: selected.activitySourceRef,
      agentHandle: 'agent_ref_unicode',
      requestId: 'req-fallback-slice',
      text: '',
      handoffBriefText: '😀'.repeat(250),
    });
    assert.equal(countUnicodeCodePoints(forwardedText), 200);
    assert.equal(forwardedText.isWellFormed(), true);
  } finally {
    reg.dispose();
  }
});

// Radix and the animation scheduler select browser APIs when first imported.
const dom = new JSDOM('<button id="opener">交接简报</button><div id="root"></div>', {
  url: 'http://localhost', pretendToBeVisual: true,
});
const browserGlobals = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
  Node: dom.window.Node, NodeFilter: dom.window.NodeFilter, MutationObserver: dom.window.MutationObserver,
  CustomEvent: dom.window.CustomEvent, Event: dom.window.Event, EventTarget: dom.window.EventTarget,
  getComputedStyle: dom.window.getComputedStyle,
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map(Object.keys(browserGlobals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(browserGlobals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
after(() => {
  dom.window.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

type HandoffDialogModule = typeof import('../src/shell/agent-chat/ZhiyuWorkHandoffDialog');
let handoff: HandoffDialogModule;
before(async () => {
  handoff = await import('../src/shell/agent-chat/ZhiyuWorkHandoffDialog');
});

async function waitForExit() {
  const deadline = Date.now() + 2000;
  while (document.querySelector('[role="dialog"]') && Date.now() < deadline) {
    await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  }
  assert.equal(document.querySelector('[role="dialog"]'), null);
  // Radix restores focus on the next timer turn after removing the portal.
  // Keep the document alive until that callback has finished.
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
}

const host = dom.window as unknown as { __nimiZhiyuWorkHandoff: ZhiyuWorkHandoffBridge };
const recipient = () => document.querySelector('[data-testid="zhiyu-handoff-recipient"]')!;
const submit = () => document.querySelector<HTMLButtonElement>('[data-testid="zhiyu-handoff-submit"]')!;
const goal = () => document.querySelector<HTMLInputElement>('[data-testid="zhiyu-handoff-goal-input"]');
async function setGoal(value: string) {
  await act(async () => {
    const field = goal()!;
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

test('A receiver is required and a selection conflict requires fresh confirmation, even for namesakes', async () => {
  const { createRoot } = await import('react-dom/client');
  const { ZhiyuLanguage } = await import('../src/production/locale.js');
  const root = createRoot(document.getElementById('root')!);
  const submitted: ZhiyuHandoffSubmitPayload[] = [];
  const lookup = Promise.withResolvers<Awaited<ReturnType<ZhiyuWorkHandoffBridge['getSelectedReceiver']>>>();
  const replacement = { ...selected, appId: 'example.other', activitySourceRef: 'other-install' };
  host.__nimiZhiyuWorkHandoff = {
    saveDraft() {},
    getSelectedReceiver: () => lookup.promise,
    async submit(payload) {
      submitted.push(payload);
      if (submitted.length === 1) {
        host.__nimiZhiyuWorkHandoff.getSelectedReceiver = async () => ({ senderScopeRef: 'sender', selected: replacement });
        return { error: 'receiverChanged' };
      }
      return { error: 'accessDenied' };
    },
  };
  const drafts: ZhiyuHandoffDrafts = {};
  const signal = new AbortController().signal;
  const refresh = () => act(async () => { recipient().querySelector('button')!.click(); });
  try {
    await act(async () => {
      root.render(React.createElement(ZhiyuLanguage.Provider, { value: 'en' },
        React.createElement(handoff.ZhiyuWorkHandoffDialog, {
          open: true, drafts, signal, conversationAnchorId: 'one', agentHandle: 'partner',
          currentDraft: 'Plan', partnerName: 'Amy', onClose() {},
        })));
    });
    assert.match(recipient().textContent!, /Checking/);
    assert.equal(submit().disabled, true);
    await act(async () => { lookup.resolve({ senderScopeRef: 'sender' }); });
    assert.match(recipient().textContent!, /Choose a PC work App in Nimi Home/);
    assert.equal(submit().disabled, true);
    await setGoal('Keep these changes');
    host.__nimiZhiyuWorkHandoff.getSelectedReceiver = async () => { throw new Error('offline'); };
    await refresh();
    assert.equal(goal(), null);
    assert.match(recipient().textContent!, /Reconnect/);
    assert.equal(submit().disabled, true);
    host.__nimiZhiyuWorkHandoff.getSelectedReceiver = getSelectedReceiver;
    await refresh();
    assert.match(recipient().textContent!, /Notes Desk.*example.notes/);
    assert.equal(goal()?.value, 'Keep these changes');
    assert.equal(submitted.length, 0);
    await act(async () => { submit().click(); });
    assert.equal(submitted[0].confirmedHandoffReceiverRef, 'notes-source');
    assert.match(recipient().textContent!, /Notes Desk.*example.other/);
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /changed/);
    assert.equal(goal()?.value, 'Keep these changes');
    assert.equal(submit().disabled, true);
    assert.equal(submitted.length, 1);
    await act(async () => { document.querySelector<HTMLInputElement>('[data-testid="zhiyu-handoff-reconfirm-checkbox"]')!.click(); });
    await act(async () => { submit().click(); });
    assert.equal(submitted[1].confirmedHandoffReceiverRef, 'other-install');
    assert.equal(submitted[1].handoffBriefText, submitted[0].handoffBriefText);
    assert.match(recipient().textContent!, /no longer have access/);
    assert.equal(submit().disabled, true);
    assert.equal(goal(), null);
    assert.equal(drafts.verified, undefined);
  } finally {
    await act(async () => { root.unmount(); });
    await waitForExit();
  }
});

test('an accepted brief can go to a new receiver only after fresh confirmation, even with the same app name and text', async () => {
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root')!);
  const submitted: ZhiyuHandoffSubmitPayload[] = [];
  const opened: unknown[] = [];
  const lookup = Promise.withResolvers<Awaited<ReturnType<ZhiyuWorkHandoffBridge['getSelectedReceiver']>>>();
  const replacement = { ...selected, activitySourceRef: 'other-install' };
  const next = { ...selected, appId: 'example.other', activitySourceRef: 'third-install' };
  const refresh = () => act(async () => { recipient().querySelector('button')!.click(); });
  const confirm = () => document.querySelector<HTMLInputElement>('[data-testid="zhiyu-handoff-reconfirm-checkbox"]');
  const receipt = () => document.querySelector('[data-testid="zhiyu-handoff-receipt"]')!;
  Object.defineProperty(dom.window, '__NIMI_ELECTRON_TEST__', {
    configurable: true,
    value: { async invoke(_command: string, input: { payload: { intent: unknown } }) {
      opened.push(input.payload.intent);
      return { status: 'accepted', confirmation: 'desktop-accepted', appliedTarget: 'open-work-session',
        bridgeId: 'desktop-open-bridge', requestId: 'desktop-open-request' };
    } },
  });
  host.__nimiZhiyuWorkHandoff = {
    saveDraft() {},
    getSelectedReceiver,
    async submit(payload) {
      submitted.push(payload);
      return {
        outcome: 'ACCEPTED', receiver: submitted.length === 1 ? selected : next,
        resolvedWorkSessionRef: 'work-' + submitted.length, sessionKind: 'pc_work',
        ownerBodyKind: 'os.pc.workspace', routeReason: 'handoff', deduplicated: false,
      };
    },
  };
  try {
    await act(async () => {
      root.render(React.createElement(handoff.ZhiyuWorkHandoffDialog, {
        open: true, drafts: {}, signal: new AbortController().signal, conversationAnchorId: 'conversation',
        agentHandle: 'partner', currentDraft: 'Same goal', partnerName: 'Amy', onClose() {},
      }));
    });
    await act(async () => submit().click());
    await refresh();
    assert.equal(submit().disabled, true);
    assert.equal(confirm(), null);
    host.__nimiZhiyuWorkHandoff.getSelectedReceiver = () => lookup.promise;
    await refresh();
    assert.equal(submit().disabled, true);
    await act(async () => { lookup.resolve({senderScopeRef: 'sender', selected: replacement}); });
    assert.equal(goal()?.value, 'Same goal');
    assert.equal(submit().disabled, true);
    assert.ok(confirm());
    assert.match(receipt().textContent!, /work-1/);
    await act(async () => confirm()!.click());
    assert.equal(submit().disabled, false);
    host.__nimiZhiyuWorkHandoff.getSelectedReceiver = async () => ({senderScopeRef: 'sender', selected: next});
    await refresh();
    assert.equal(confirm()?.checked, false);
    assert.equal(submit().disabled, true);
    assert.equal(submitted.length, 1);
    assert.match(recipient().textContent!, /example.other/);
    assert.match(receipt().textContent!, /example.notes/);
    await act(async () => receipt().querySelector('button')!.click());
    assert.deepEqual(opened, [{ kind: 'open-work-session', workSessionRef: 'work-1' }]);
    await act(async () => confirm()!.click());
    await act(async () => submit().click());
    assert.equal(submitted.length, 2);
    assert.equal(submitted[1].confirmedHandoffReceiverRef, 'third-install');
    assert.equal(submitted[1].handoffBriefText, submitted[0].handoffBriefText);
    assert.notEqual(submitted[1].requestId, submitted[0].requestId);
    assert.match(receipt().textContent!, /example.other.*work-2/s);
    assert.equal(submit().disabled, true);
  } finally {
    Reflect.deleteProperty(dom.window, '__NIMI_ELECTRON_TEST__');
    await act(async () => root.unmount());
    await waitForExit();
  }
});

test('Desktop connection remount verifies the sender before recovering a pending brief and the next draft', async () => {
  const { createRoot } = await import('react-dom/client');
  const { ZhiyuNavigationOwner, useDesktopHandoffDrafts, useZhiyuNavigationOwner } = await import('../src/shell/app/navigation.js');
  const root = createRoot(document.getElementById('root')!);
  const submitted: ZhiyuHandoffSubmitPayload[] = [];
  const first = Promise.withResolvers<ZhiyuHandoffSubmitResult>();
  const lookup = Promise.withResolvers<Awaited<ReturnType<ZhiyuWorkHandoffBridge['getSelectedReceiver']>>>();
  const queued: ZhiyuHandoffSubmitResult = {
    outcome: 'DEFERRED_BODY_OFFLINE', receiver, resolvedWorkSessionRef: 'original-session',
    sessionKind: 'pc_work', ownerBodyKind: 'os.pc.workspace', routeReason: 'body_offline_queued',
    workSessionStatus: 'queued_body_offline', deduplicated: true,
  };
  host.__nimiZhiyuWorkHandoff = {
    saveDraft() {},
    getSelectedReceiver,
    async submit(payload) {
      submitted.push(payload);
      if (submitted.length === 1) return first.promise;
      return submitted.length === 2 ? queued : { ...queued, workSessionStatus: 'active' };
    },
  };
  let controller = new AbortController();
  function Conversation() {
    const { handoffDrafts, runtimeSignal, viewKey } = useZhiyuNavigationOwner();
    return React.createElement(handoff.ZhiyuWorkHandoffDialog, {
      open: true, drafts: handoffDrafts!, signal: runtimeSignal, conversationAnchorId: 'stable-conversation',
      agentHandle: 'handle-' + viewKey, partnerName: 'Amy', currentDraft: 'First brief', onClose() {},
    });
  }
  function Desktop({ connection, signedOut }: { connection: string | null; signedOut: boolean }) {
    const drafts = useDesktopHandoffDrafts({
      identity: { status: signedOut ? 'signed-out' : connection ? 'signed-in' : 'unavailable' },
      runtime: { status: connection ? 'connected' : 'unavailable' },
      view: connection ? { viewKey: connection, scope: { viewKey: connection, signal: controller.signal } } : null,
      revoked: false, issue: null,
    } as Parameters<typeof useDesktopHandoffDrafts>[0]);
    return connection ? React.createElement(ZhiyuNavigationOwner, {
      key: connection, viewKey: connection, runtimeSignal: controller.signal, handoffDrafts: drafts,
      children: React.createElement(Conversation),
    }) : null;
  }
  const render = async (connection: string | null, signedOut = false) => {
    await act(async () => {
      if (!connection) controller.abort();
      else controller = new AbortController();
      root.render(React.createElement(Desktop, { connection, signedOut }));
    });
  };
  try {
    await render('one');
    await act(async () => { submit().click(); });
    await setGoal('Private next draft');
    await render(null);
    host.__nimiZhiyuWorkHandoff.getSelectedReceiver = () => lookup.promise;
    await render('two');
    assert.equal(goal(), null);
    assert.equal(submit().disabled, true);
    assert.doesNotMatch(document.body.textContent!, /Private next draft/);
    const changedDefault = { ...selected, appId: 'example.other', activitySourceRef: 'other-install' };
    await act(async () => { lookup.resolve({ senderScopeRef: 'sender', selected: changedDefault }); });
    assert.equal(submitted.length, 1, 'no automatic resubmission');
    assert.match(recipient().textContent!, /example.other/);
    assert.equal(goal()?.value, 'Private next draft');
    assert.match(document.body.textContent!, /原接收方.*example.notes/);
    const retry = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('重试同一版本'));
    await act(async () => { retry!.click(); });
    assert.deepEqual(submitted[1], { ...submitted[0], agentHandle: 'handle-two' });
    assert.equal(goal()?.value, 'Private next draft');
    assert.match(document.body.textContent!, /original-session/);
    await setGoal('First brief');
    await act(async () => { submit().click(); });
    assert.deepEqual(submitted[2], submitted[1]);
    assert.match(document.body.textContent!, /工作会话当前处于活动状态/);
    await act(async () => { first.resolve(queued); });
    assert.match(document.body.textContent!, /工作会话当前处于活动状态/, 'late receipt cannot roll back a newer check');
    await setGoal('Private next draft');
    await render(null);
    host.__nimiZhiyuWorkHandoff.getSelectedReceiver = async () => ({ senderScopeRef: 'new-registration', selected });
    await render('three');
    assert.equal(goal()?.value, 'First brief');
    assert.doesNotMatch(document.body.textContent!, /original-session|Private next draft/);
    await setGoal('After switch');
    await render(null, true);
    await render('four');
    assert.equal(goal()?.value, 'First brief');
  } finally {
    await act(async () => { root.unmount(); });
    await waitForExit();
  }
});

test('A native window replacement can recover only its verified brief, including an offline receipt after retirement', async () => {
  const { createRoot } = await import('react-dom/client');
  const { handlers, ipcMain } = createHandoffIpc();
  const submitted: Record<string, unknown>[] = [];
  let senderScopeRef = 'verified-registration';
  let windowId = 0;
  const reg = registerZhiyuWorkHandoffIpc({
    ipcMain,
    authorizeSender: (event) => event.sender.id === windowId,
    getAgentSessionClient: () => ({
      async getSelectedPcWorkHandoffReceiver() {
        return { senderScopeRef, selected: windowId === 1 ? selected : { ...selected, appId: 'new.app', activitySourceRef: 'other' } };
      },
      async routeAndSubmitInput(request: Record<string, unknown>) {
        submitted.push(request);
        if (submitted.length === 1) throw new Error('offline');
        return {
          outcome: 3, handoffReceiver: { ...selected, displayName: '' }, resolvedWorkSessionRef: 'retired-ws',
          workSessionRecord: { status: 'active' }, deduplicated: true,
        };
      },
    } as never),
  });
  const disconnected = { reasonCode: 'runtime-service-unavailable', retryable: true };
  let root: ReturnType<typeof createRoot>;
  const open = async () => {
    root = createRoot(document.getElementById('root')!);
    const event = { sender: { id: ++windowId } };
    host.__nimiZhiyuWorkHandoff = {
      getSelectedReceiver: anchor => handlers.get(ZHIYU_WORK_HANDOFF_RECEIVER_CHANNEL)!(event, anchor) as ReturnType<ZhiyuWorkHandoffBridge['getSelectedReceiver']>,
      saveDraft(sender, anchor, draft) {
        assert.doesNotMatch(draft ?? '', /private history/);
        ipcMain.emit(ZHIYU_WORK_HANDOFF_DRAFT_CHANNEL, event, sender, anchor, draft);
      },
      submit: payload => handlers.get(ZHIYU_WORK_HANDOFF_SUBMIT_CHANNEL)!(event, payload) as ReturnType<ZhiyuWorkHandoffBridge['submit']>,
    };
    await act(async () => {
      root.render(React.createElement(handoff.ZhiyuWorkHandoffDialog, {
        open: true, drafts: {}, signal: new AbortController().signal, conversationAnchorId: 'anchor',
        partnerName: 'Amy', agentHandle: 'handle-' + windowId, currentDraft: 'Initial draft',
        recentTopicHints: ['private history'], onClose() {},
      }));
    });
  };
  const close = async (reason?: typeof disconnected) => {
    reg.invalidate(reason);
    await act(async () => root.unmount());
  };
  try {
    await open();
    await setGoal('Confirmed brief');
    await act(async () => submit().click());
    await setGoal('Next brief');
    await close(disconnected);
    await open();
    assert.equal(goal()?.value, 'Next brief');
    assert.equal(submitted.length, 1);
    assert.match(recipient().textContent!, /new.app/);
    const retry = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('重试同一版本'));
    await act(async () => retry!.click());
    assert.deepEqual(submitted[1], { ...submitted[0], agentHandle: 'handle-2' });
    assert.equal(goal()?.value, 'Next brief');
    const receipt = document.querySelector('[data-testid="zhiyu-handoff-receipt"]')!;
    assert.match(receipt.textContent!, /原接收应用已不可用/);
    assert.match(receipt.textContent!, /Notes Desk.*example.notes/);
    assert.match(receipt.textContent!, /retired-ws/);
    assert.doesNotMatch(receipt.textContent!, /现已送达|new.app/);
    assert.ok(![...document.querySelectorAll('button')].some(button => button.textContent?.includes('打开')));
    await close(disconnected);
    senderScopeRef = 'different-registration';
    await open();
    assert.equal(goal()?.value, 'Initial draft');
    assert.doesNotMatch(document.body.textContent!, /Confirmed brief|Next brief|retired-ws/);
    for (const cause of [{ reasonCode: 'revoked', retryable: true }, undefined]) {
      await setGoal('Do not restore');
      await close(cause);
      await open();
      assert.equal(goal()?.value, 'Initial draft');
    }
  } finally {
    await close();
    reg.dispose();
    await waitForExit();
  }
});

test('Rechecking an offline brief keeps both original session links distinct and does not infer delivery from active', async () => {
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root')!);
  const opened: unknown[] = [];
  const requests: ZhiyuHandoffSubmitPayload[] = [];
  Object.defineProperty(dom.window, '__NIMI_ELECTRON_TEST__', {
    configurable: true,
    value: {
      async invoke(_command: string, input: { payload: { intent: unknown } }) {
        opened.push(input.payload.intent);
        return {
          status: 'accepted', confirmation: 'desktop-accepted', appliedTarget: 'open-work-session',
          bridgeId: 'desktop-open-bridge', requestId: 'desktop-open-request',
        };
      },
    },
  });
  let retired = false;
  host.__nimiZhiyuWorkHandoff = {
    getSelectedReceiver,
    saveDraft() {},
    async submit(payload) {
      requests.push(payload);
      const firstBrief = payload.text === 'Brief A';
      return {
        outcome: firstBrief ? 'DEFERRED_BODY_OFFLINE' : 'ACCEPTED',
        workSessionStatus: requests.length === 1 ? 'queued_body_offline' : 'active',
        resolvedWorkSessionRef: firstBrief ? 'ws_a' : 'ws_b',
        receiver: retired && firstBrief ? { ...receiver, displayName: '' } : receiver,
        sessionKind: 'pc_work', ownerBodyKind: 'os.pc.workspace', routeReason: 'ok', deduplicated: requests.length > 2,
      };
    },
  };
  const receipt = (outcome: string) => document.querySelector(`[data-testid="zhiyu-handoff-receipt"][data-outcome="${outcome}"]`)!;
  const button = (card: Element, prefix: string) =>
    [...card.querySelectorAll('button')].find(item => item.textContent?.startsWith(prefix));
  try {
    await act(async () => {
      root.render(React.createElement(handoff.ZhiyuWorkHandoffDialog, {
        open: true, drafts: {}, signal: new AbortController().signal, conversationAnchorId: 'anchor',
        partnerName: 'Amy', agentHandle: 'agent', currentDraft: 'Brief A', onClose() {},
      }));
    });
    await act(async () => submit().click());
    await setGoal('Brief B');
    await act(async () => document.querySelector<HTMLInputElement>('[data-testid="zhiyu-handoff-reconfirm-checkbox"]')!.click());
    await act(async () => submit().click());
    const a = receipt('DEFERRED_BODY_OFFLINE');
    const b = receipt('ACCEPTED');
    assert.match(a.textContent!, /等待接收应用上线/);
    await act(async () => button(a, '重检')!.click());
    assert.deepEqual(requests[2], requests[0]);
    assert.match(a.textContent!, /工作会话当前处于活动状态.*Brief A.*ws_a/s);
    assert.match(b.textContent!, /请求已受理.*Brief B.*ws_b/s);
    assert.doesNotMatch(a.textContent! + b.textContent!, /已送达|已收到|已完成/);
    assert.equal(goal()?.value, 'Brief B');
    await act(async () => button(a, '打开')!.click());
    await act(async () => button(b, '打开')!.click());
    assert.deepEqual(opened, [
      { kind: 'open-work-session', workSessionRef: 'ws_a' },
      { kind: 'open-work-session', workSessionRef: 'ws_b' },
    ]);
    assert.equal(document.querySelector('[role="alert"]'), null);
    retired = true;
    await act(async () => button(a, '重检')!.click());
    assert.match(a.textContent!, /原接收应用已不可用/);
    assert.equal(button(a, '打开'), undefined);
    await act(async () => button(b, '打开')!.click());
    assert.deepEqual(opened[2], { kind: 'open-work-session', workSessionRef: 'ws_b' });
  } finally {
    Reflect.deleteProperty(dom.window, '__NIMI_ELECTRON_TEST__');
    await act(async () => root.unmount());
    await waitForExit();
  }
});

test('C1 ZhiyuWorkHandoffDialog keeps draft editable across DEFERRED_BODY_OFFLINE and reopen, enforces re-confirmation on edits, and distinguishes retry vs new send', async () => {
  const drafts: ZhiyuHandoffDrafts = {};
  const signal = new AbortController().signal;

  const submitted: ZhiyuHandoffSubmitPayload[] = [];
  const nextResponses: Array<() => Promise<ZhiyuHandoffSubmitResult>> = [];
  host.__nimiZhiyuWorkHandoff = {
    saveDraft() {},
    getSelectedReceiver,
    async submit(payload) {
      submitted.push(payload);
      const handler = nextResponses.shift();
      if (!handler) {
        throw new Error('unexpected submit without mocked response');
      }
      return handler();
    },
  };

  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);

  let closeRequested = false;
  const { ZhiyuLanguage } = await import('../src/production/locale.js');
  const renderDialog = async (open: boolean, language: 'zh' | 'en' = 'zh') => {
    await act(async () => {
      root.render(React.createElement(ZhiyuLanguage.Provider, { value: language }, React.createElement(handoff.ZhiyuWorkHandoffDialog, {
        open, conversationAnchorId: 'conversation-A', signal, drafts,
        partnerName: '小满',
        agentHandle: 'agent_ref_xiaoman',
        currentDraft: '整理五一出行方案',
        recentTopicHints: ['日期：5月1日-5月4日', '预算：5000元以内', '私密吐槽（不勾选）'],
        onClose: () => { closeRequested = true; },
      })));
    });
  };

  const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = el instanceof dom.window.HTMLTextAreaElement
      ? dom.window.HTMLTextAreaElement.prototype
      : dom.window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    descriptor?.set?.call(el, value);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };

  try {
    const opener = document.getElementById('opener')!;
    opener.focus();
    await renderDialog(true);

    const dialog = dom.window.document.querySelector('[data-testid="zhiyu-work-handoff-dialog"]');
    assert.ok(dialog, 'dialog should render');
    assert.equal(document.activeElement, dialog.querySelector('[aria-label="关闭交接简报"]'));
    assert.match(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent ?? '', /电脑工作应用/);
    assert.match(dialog.querySelector('[data-testid="zhiyu-handoff-recipient"]')?.textContent ?? '', /Notes Desk.*example.notes/);

    // Check first two points (leave private third point unchecked).
    const checkboxes = [...dialog.querySelectorAll('fieldset input[type="checkbox"]')] as HTMLInputElement[];
    assert.equal(checkboxes.length, 3);
    assert.ok(checkboxes.every((cb) => !cb.checked));
    await act(async () => { checkboxes[0].click(); });
    await act(async () => { checkboxes[1].click(); });

    const notesInput = dialog.querySelector('[data-testid="zhiyu-handoff-notes-input"]') as HTMLTextAreaElement;
    await act(async () => { setNativeValue(notesInput, '输出 Markdown 表格'); });

    // 1. Submit -> controlled DEFERRED_BODY_OFFLINE receipt.
    nextResponses.push(async () => ({
      outcome: 'DEFERRED_BODY_OFFLINE',
      workSessionStatus: 'queued_body_offline',
      receiver,
      resolvedWorkSessionRef: 'ws_deferred_ui_1',
      sessionKind: 'pc_work',
      ownerBodyKind: 'os.pc.workspace',
      routeReason: 'body_offline_queued',
      deduplicated: false,
    }));
    const submitBtn = () => dom.window.document.querySelector('[data-testid="zhiyu-handoff-submit"]') as HTMLButtonElement;
    await act(async () => { submitBtn().click(); });

    assert.equal(submitted.length, 1);
    const firstReqId = submitted[0].requestId;
    assert.equal(submitted[0].confirmedHandoffReceiverRef, selected.activitySourceRef);
    assert.match(submitted[0].handoffBriefText, /日期：5月1日-5月4日/);
    assert.match(submitted[0].handoffBriefText, /预算：5000元以内/);
    assert.doesNotMatch(submitted[0].handoffBriefText, /私密吐槽/);

    // Verify in-flight receipt + original payload + fieldset stays editable!
    const receiptEl = dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]');
    assert.equal(receiptEl?.getAttribute('data-outcome'), 'DEFERRED_BODY_OFFLINE');
    assert.equal(receiptEl?.getAttribute('data-recipient-app-id'), 'example.notes');
    assert.match(receiptEl?.textContent ?? '', /Notes Desk/);
    assert.match(receiptEl?.textContent ?? '', /等待接收应用上线/);

    // Internal work session ref is disclosed inside a collapsed <details> element, not inline in primary copy.
    const deferredDetails = receiptEl?.querySelector('[data-testid="zhiyu-handoff-session-details"]') as HTMLDetailsElement | null;
    assert.ok(deferredDetails, 'session details disclosure must exist for on-demand inspection');
    assert.equal(deferredDetails.open, false, 'session ref details should stay collapsed by default');
    assert.match(deferredDetails.textContent ?? '', /ws_deferred_ui_1/);
    assert.equal(
      dom.window.document.querySelector('[data-testid="zhiyu-handoff-inflight-brief"]')?.textContent,
      submitted[0].handoffBriefText,
    );
    const fieldsetAfterDeferred = dom.window.document.querySelector('fieldset') as HTMLFieldSetElement;
    assert.equal(fieldsetAfterDeferred.disabled, false, 'fieldset must remain editable after DEFERRED_BODY_OFFLINE');

    // Re-checking identical in-flight version reuses the EXACT same requestId (idempotent, no duplicate).
    await renderDialog(true, 'en');
    assert.equal(submitBtn().textContent, 'Check status');
    assert.match(dialog.textContent ?? '', /Queued for/);
    assert.match(dialog.textContent ?? '', /Only the brief you confirm is shared/);
    assert.equal(dialog.querySelector('[data-testid="zhiyu-handoff-inflight-brief"]')?.textContent, submitted[0].handoffBriefText);
    assert.equal(submitted.length, 1);
    nextResponses.push(async () => ({
      outcome: 'DEFERRED_BODY_OFFLINE',
      workSessionStatus: 'active',
      receiver,
      resolvedWorkSessionRef: 'ws_deferred_ui_1',
      sessionKind: 'pc_work',
      ownerBodyKind: 'os.pc.workspace',
      routeReason: 'body_offline_queued',
      deduplicated: true,
    }));
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 2);
    assert.equal(submitted[1].requestId, firstReqId, 'idempotent re-check must reuse same requestId');
    assert.equal(submitted[1].handoffBriefText, submitted[0].handoffBriefText);
    assert.match(receiptEl?.textContent ?? '', /work session is now active/);
    assert.doesNotMatch(receiptEl?.textContent ?? '', /completed|comes online|received|delivered/);

    // 2. Close and reopen dialog -> selections, notes, and DEFERRED_BODY_OFFLINE receipt MUST persist!
    await act(async () => {
      document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(closeRequested, true);
    await renderDialog(false);
    await waitForExit();
    assert.equal(document.activeElement, opener);
    await renderDialog(true);

    const reopenedCheckboxes = [...dom.window.document.querySelectorAll('fieldset input[type="checkbox"]')] as HTMLInputElement[];
    assert.equal(reopenedCheckboxes[0].checked, true, 'first point selection must survive close/reopen');
    assert.equal(reopenedCheckboxes[1].checked, true, 'second point selection must survive close/reopen');
    assert.equal(reopenedCheckboxes[2].checked, false, 'unchecked private point must stay unchecked');
    assert.equal((dom.window.document.querySelector('[data-testid="zhiyu-handoff-notes-input"]') as HTMLTextAreaElement).value, '输出 Markdown 表格');
    assert.equal(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]')?.getAttribute('data-outcome'), 'DEFERRED_BODY_OFFLINE');
    assert.match(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]')?.textContent ?? '', /工作会话当前处于活动状态/);

    // 3. Edit draft after DEFERRED_BODY_OFFLINE -> requires explicit re-confirmation before submitting a new handoff!
    const goalInput = dom.window.document.querySelector('[data-testid="zhiyu-handoff-goal-input"]') as HTMLInputElement;
    await act(async () => { setNativeValue(goalInput, '整理五一出行方案（含高铁车次）'); });

    // Original in-flight payload banner must stay intact and unchanged.
    assert.equal(
      dom.window.document.querySelector('[data-testid="zhiyu-handoff-inflight-brief"]')?.textContent,
      submitted[0].handoffBriefText,
    );
    const reconfirmCheckbox = dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]') as HTMLInputElement;
    assert.ok(reconfirmCheckbox, 're-confirmation checkbox must appear for revised draft');
    assert.equal(reconfirmCheckbox.checked, false);
    assert.equal(submitBtn().disabled, true, 'submit must stay blocked until revised draft + recipient are re-confirmed');

    // Check re-confirmation -> editing again resets re-confirmation!
    await act(async () => { reconfirmCheckbox.click(); });
    assert.equal(submitBtn().disabled, false);
    await act(async () => { setNativeValue(goalInput, '整理五一出行方案（含高铁与酒店）'); });
    assert.equal((dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]') as HTMLInputElement).checked, false);
    assert.equal(submitBtn().disabled, true);

    // Confirm revised draft and submit -> first hits a transient rejection/failure!
    await act(async () => { (dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]') as HTMLInputElement).click(); });
    nextResponses.push(async () => { throw new Error('IPC 通道暂时中断'); });
    await act(async () => { submitBtn().click(); });

    assert.equal(submitted.length, 3);
    const revisedReqId = submitted[2].requestId;
    assert.notEqual(revisedReqId, firstReqId, 'revised draft must mint a brand-new requestId');
    assert.match(submitted[2].handoffBriefText, /含高铁与酒店/);
    assert.match(dom.window.document.querySelector('[data-testid="zhiyu-handoff-error"]')?.textContent ?? '', /IPC 通道暂时中断/);

    // 4. Retry unchanged revised draft after error -> MUST reuse revisedReqId (no duplicate delivery)!
    nextResponses.push(async () => ({
      outcome: 'AMBIGUOUS_CANDIDATES',
      receiver,
      resolvedWorkSessionRef: '',
      sessionKind: 'pc_work',
      ownerBodyKind: 'os.pc.workspace',
      routeReason: 'ambiguous',
      deduplicated: false,
    }));
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 4);
    assert.equal(submitted[3].requestId, revisedReqId, 'retry of unchanged unconfirmed draft must reuse requestId');
    assert.match(dom.window.document.querySelector('[data-testid="zhiyu-handoff-error"]')?.textContent ?? '', /多个可继续/);

    // 5. After AMBIGUOUS_CANDIDATES, clarify goal, re-confirm, and submit -> mints fresh requestId and gets ACCEPTED!
    await act(async () => { setNativeValue(goalInput, '新建独立文档：五一出行方案（含高铁与酒店）'); });
    await act(async () => { (dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]') as HTMLInputElement).click(); });
    nextResponses.push(async () => ({
      outcome: 'ACCEPTED',
      receiver,
      resolvedWorkSessionRef: 'ws_accepted_ui_2',
      sessionKind: 'pc_work',
      ownerBodyKind: 'os.pc.workspace',
      routeReason: 'explicit_zhiyu_handoff',
      deduplicated: false,
    }));
    await act(async () => { submitBtn().click(); });

    assert.equal(submitted.length, 5);
    assert.notEqual(submitted[4].requestId, revisedReqId, 'clarified draft after ambiguity must mint a fresh requestId');
    const acceptedReceipt = dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"][data-outcome="ACCEPTED"]');
    assert.ok(acceptedReceipt, 'ACCEPTED receipt must render');
    assert.equal(acceptedReceipt.getAttribute('data-recipient-app-id'), receiver.appId);
    assert.match(acceptedReceipt.textContent ?? '', /Notes Desk/);
    assert.match(acceptedReceipt.textContent ?? '', /ws_accepted_ui_2/);
  } finally {
    await act(async () => { root.unmount(); });
    await waitForExit();
  }
});

test('C1 ZhiyuWorkHandoffDialog preserves requestId and late DEFERRED_BODY_OFFLINE/ACCEPTED receipts when closed before receipt returns, scopes by account+partner, and isolates late old receipts from newer versions', async () => {
  const drafts: ZhiyuHandoffDrafts = {};
  const signal = new AbortController().signal;

  type DeferredCall = {
    readonly payload: ZhiyuHandoffSubmitPayload;
    readonly resolve: (value: ZhiyuHandoffSubmitResult) => void;
    readonly reject: (reason?: unknown) => void;
  };
  const submitted: ZhiyuHandoffSubmitPayload[] = [];
  const pendingCalls: DeferredCall[] = [];
  // Deterministic Runtime-equivalent idempotency table keyed by (agentHandle, requestId).
  // Mirrors router.go:267 where same requestId + payload deduplicates to one task and a new
  // requestId creates a distinct task.
  const runtimeTasksByReqId = new Map<string, { ref: string; brief: string }>();
  const runtimeCreatedRefs: string[] = [];
  let autoMode: ((payload: ZhiyuHandoffSubmitPayload) => Promise<ZhiyuHandoffSubmitResult>) | null = null;

  const makeDeferredResult = (
    payload: ZhiyuHandoffSubmitPayload,
    outcome: 'DEFERRED_BODY_OFFLINE' | 'ACCEPTED' = 'DEFERRED_BODY_OFFLINE',
  ): ZhiyuHandoffSubmitResult => {
    const key = `${payload.agentHandle}::${payload.requestId}`;
    const existing = runtimeTasksByReqId.get(key);
    if (existing) {
      assert.equal(existing.brief, payload.handoffBriefText, 'reused requestId must carry identical brief text');
      return {
        outcome,
        receiver,
        resolvedWorkSessionRef: existing.ref,
        sessionKind: 'pc_work',
        ownerBodyKind: 'os.pc.workspace',
        routeReason: outcome === 'ACCEPTED' ? 'explicit_zhiyu_handoff' : 'body_offline_queued',
        deduplicated: true,
      };
    }
    const ref = `ws_rt_${runtimeCreatedRefs.length + 1}`;
    runtimeCreatedRefs.push(ref);
    runtimeTasksByReqId.set(key, { ref, brief: payload.handoffBriefText });
    return {
      outcome,
      receiver,
      resolvedWorkSessionRef: ref,
      sessionKind: 'pc_work',
      ownerBodyKind: 'os.pc.workspace',
      routeReason: outcome === 'ACCEPTED' ? 'explicit_zhiyu_handoff' : 'body_offline_queued',
      deduplicated: false,
    };
  };

  let senderScopeRef = 'acct_alpha';
  host.__nimiZhiyuWorkHandoff = {
    saveDraft() {},
    async getSelectedReceiver() { return { senderScopeRef, selected }; },
    submit(payload) {
      submitted.push(payload);
      if (autoMode) {
        return autoMode(payload);
      }
      return new Promise<ZhiyuHandoffSubmitResult>((resolve, reject) => {
        pendingCalls.push({ payload, resolve, reject });
      });
    },
  };

  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);

  const renderDialog = async (props: {
    open: boolean;
    viewKey?: string | null;
    partnerName?: string;
    agentHandle?: string | null;
    currentDraft?: string;
    recentTopicHints?: readonly string[];
  }) => {
    senderScopeRef = props.viewKey ?? 'acct_alpha';
    await act(async () => {
      root.render(React.createElement(handoff.ZhiyuWorkHandoffDialog, {
        open: props.open, signal, drafts,
        key: props.viewKey ?? 'acct_alpha',
        conversationAnchorId: props.agentHandle ?? 'agent_ref_xiaoman',
        partnerName: props.partnerName ?? '小满',
        agentHandle: props.agentHandle === undefined ? 'agent_ref_xiaoman' : props.agentHandle,
        currentDraft: props.currentDraft ?? '整理季度复盘报告',
        recentTopicHints: props.recentTopicHints ?? ['核心指标汇总'],
        onClose: () => {},
      }));
    });
  };

  const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = el instanceof dom.window.HTMLTextAreaElement
      ? dom.window.HTMLTextAreaElement.prototype
      : dom.window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    descriptor?.set?.call(el, value);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };

  const submitBtn = () => dom.window.document.querySelector('[data-testid="zhiyu-handoff-submit"]') as HTMLButtonElement;

  try {
    // === Case A: Close BEFORE DEFERRED_BODY_OFFLINE returns (prefilled unedited brief) ===
    await renderDialog({ open: true });
    assert.match(submitBtn().textContent ?? '', /确认交给电脑工作应用/);

    // Submit with prefilled brief (no manual edits) and IMMEDIATELY close dialog before IPC resolves.
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 1);
    assert.equal(pendingCalls.length, 1);
    const req1 = submitted[0].requestId;

    await renderDialog({ open: false });
    await waitForExit();

    // DEFERRED_BODY_OFFLINE arrives while dialog is CLOSED.
    const call1 = pendingCalls.shift()!;
    await act(async () => {
      call1.resolve(makeDeferredResult(call1.payload, 'DEFERRED_BODY_OFFLINE'));
    });

    // Reopen dialog -> MUST display original DEFERRED_BODY_OFFLINE receipt and NOT revert to first-time confirm!
    await renderDialog({ open: true });
    const receiptA = dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]');
    assert.equal(receiptA?.getAttribute('data-outcome'), 'DEFERRED_BODY_OFFLINE');
    assert.match(receiptA?.textContent ?? '', /ws_rt_1/);
    assert.equal(
      dom.window.document.querySelector('[data-testid="zhiyu-handoff-inflight-brief"]')?.textContent,
      submitted[0].handoffBriefText,
    );
    assert.match(submitBtn().textContent ?? '', /重检同一版本状态/);

    // Clicking again with unchanged brief MUST reuse req1 and map to the SAME single Runtime task (ws_rt_1).
    autoMode = async (p) => makeDeferredResult(p, 'DEFERRED_BODY_OFFLINE');
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 2);
    assert.equal(submitted[1].requestId, req1, 're-submit of identical brief after close-before-receipt must reuse original requestId');
    assert.deepEqual(runtimeCreatedRefs, ['ws_rt_1'], 'Runtime must still have only ONE task for the repeated action');
    autoMode = null;

    // === Case B: Partner switch & Account switch isolation while another partner has an in-flight request ===
    // Partner B (agent_ref_lin) opens -> MUST NOT see Partner A's queued receipt or brief!
    await renderDialog({
      open: true,
      viewKey: 'acct_alpha',
      partnerName: '阿林',
      agentHandle: 'agent_ref_lin',
      currentDraft: '整理后端接口文档',
    });
    assert.equal(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]'), null);
    assert.match(submitBtn().textContent ?? '', /确认交给电脑工作应用/);

    // Partner B submits and immediately closes dialog -> switch to Partner A BEFORE Partner B's receipt returns.
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 3);
    const partnerBReq1 = submitted[2].requestId;
    assert.notEqual(partnerBReq1, req1);
    await renderDialog({ open: false, partnerName: '阿林', agentHandle: 'agent_ref_lin', currentDraft: '整理后端接口文档' });

    // Reopen Partner B BEFORE receipt returns -> MUST show awaiting-receipt status and block duplicate send.
    await renderDialog({ open: true, partnerName: '阿林', agentHandle: 'agent_ref_lin', currentDraft: '整理后端接口文档' });
    assert.ok(dom.window.document.querySelector('[data-testid="zhiyu-handoff-awaiting"]'));
    assert.equal(submitBtn().disabled, true, 'must not allow double-submit while original request is still awaiting receipt');

    // Switch to Partner A while Partner B is still pending -> Partner B resolves late while Partner A is open!
    await renderDialog({ open: true, viewKey: 'acct_alpha', partnerName: '小满', agentHandle: 'agent_ref_xiaoman' });
    const callPartnerB = pendingCalls.shift()!;
    await act(async () => {
      callPartnerB.resolve(makeDeferredResult(callPartnerB.payload, 'DEFERRED_BODY_OFFLINE'));
    });

    // Partner A MUST still show only Partner A's ws_rt_1 receipt, never Partner B's ws_rt_2!
    assert.match(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]')?.textContent ?? '', /ws_rt_1/);
    assert.doesNotMatch(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]')?.textContent ?? '', /ws_rt_2/);

    // Switching back to Partner B reveals Partner B's settled ws_rt_2 receipt and reuses partnerBReq1.
    await renderDialog({ open: true, viewKey: 'acct_alpha', partnerName: '阿林', agentHandle: 'agent_ref_lin', currentDraft: '整理后端接口文档' });
    assert.match(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]')?.textContent ?? '', /ws_rt_2/);
    autoMode = async (p) => makeDeferredResult(p, 'DEFERRED_BODY_OFFLINE');
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted[3].requestId, partnerBReq1);
    assert.deepEqual(runtimeCreatedRefs, ['ws_rt_1', 'ws_rt_2']);
    autoMode = null;

    // Switching account (acct_beta) with the SAME agentHandle MUST NOT leak acct_alpha's receipt!
    await renderDialog({ open: true, viewKey: 'acct_beta', partnerName: '小满', agentHandle: 'agent_ref_xiaoman', currentDraft: '新账号任务' });
    assert.equal(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]'), null);
    assert.match(submitBtn().textContent ?? '', /确认交给电脑工作应用/);

    // === Case C: Late old receipt MUST NOT attach to a revised / newer submitted version ===
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 5);
    const betaReqV1 = submitted[4].requestId;
    assert.equal(pendingCalls.length, 1);

    // User edits draft to v2 while v1 is still pending, re-confirms, and submits v2 as a brand-new task.
    const goalInput = dom.window.document.querySelector('[data-testid="zhiyu-handoff-goal-input"]') as HTMLInputElement;
    await act(async () => { setNativeValue(goalInput, '新账号任务 v2（最终版）'); });
    const reconfirm = dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]') as HTMLInputElement;
    assert.ok(reconfirm, 'editing while v1 is awaiting receipt requires explicit re-confirmation');
    assert.equal(submitBtn().disabled, true);
    await act(async () => { reconfirm.click(); });
    assert.equal(submitBtn().disabled, false);

    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 6);
    const betaReqV2 = submitted[5].requestId;
    assert.notEqual(betaReqV2, betaReqV1, 'confirmed revised draft must mint a fresh requestId');
    assert.equal(pendingCalls.length, 2);

    // v2 settles FIRST with ACCEPTED (ws_rt_3).
    const [callV1, callV2] = [pendingCalls.shift()!, pendingCalls.shift()!];
    await act(async () => {
      callV2.resolve(makeDeferredResult(callV2.payload, 'ACCEPTED'));
    });
    const acceptedV2 = dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"][data-outcome="ACCEPTED"]');
    assert.ok(acceptedV2);
    assert.match(acceptedV2.textContent ?? '', /ws_rt_3/);

    // Now old v1 arrives LATE with DEFERRED_BODY_OFFLINE (ws_rt_4) -> MUST NOT overwrite or attach to v2!
    await act(async () => {
      callV1.resolve(makeDeferredResult(callV1.payload, 'DEFERRED_BODY_OFFLINE'));
    });
    const receiptsAfterLateV1 = [...dom.window.document.querySelectorAll('[data-testid="zhiyu-handoff-receipt"]')];
    assert.equal(receiptsAfterLateV1.length, 1, 'late stale v1 receipt must not attach alongside or replace v2');
    assert.equal(receiptsAfterLateV1[0].getAttribute('data-outcome'), 'ACCEPTED');
    assert.match(receiptsAfterLateV1[0].textContent ?? '', /ws_rt_3/);
    assert.doesNotMatch(receiptsAfterLateV1[0].textContent ?? '', /ws_rt_4/);

    // === Case D: Close BEFORE ACCEPTED returns -> reopen shows unseen ACCEPTED receipt & blocks duplicate ===
    await renderDialog({ open: true, viewKey: 'acct_gamma', partnerName: '小满', agentHandle: 'agent_ref_xiaoman', currentDraft: '立即关闭等确认' });
    await act(async () => { submitBtn().click(); });
    assert.equal(pendingCalls.length, 1);
    const gammaCall = pendingCalls.shift()!;
    await renderDialog({ open: false, viewKey: 'acct_gamma', partnerName: '小满', agentHandle: 'agent_ref_xiaoman', currentDraft: '立即关闭等确认' });
    await act(async () => {
      gammaCall.resolve(makeDeferredResult(gammaCall.payload, 'ACCEPTED'));
    });
    // First reopen after ACCEPTED arrived while closed: user MUST see ACCEPTED receipt and submit is disabled for identical text!
    await renderDialog({ open: true, viewKey: 'acct_gamma', partnerName: '小满', agentHandle: 'agent_ref_xiaoman', currentDraft: '立即关闭等确认' });
    const unseenAccepted = dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"][data-outcome="ACCEPTED"]');
    assert.ok(unseenAccepted, 'ACCEPTED receipt that arrived while closed must be shown on reopen');
    assert.equal(submitBtn().disabled, true, 'must block duplicate submit of already-accepted identical brief');
    // Closing AFTER seeing ACCEPTED and reopening starts a fresh draft cleanly.
    await renderDialog({ open: false, viewKey: 'acct_gamma', partnerName: '小满', agentHandle: 'agent_ref_xiaoman', currentDraft: '下一笔新任务' });
    await renderDialog({ open: true, viewKey: 'acct_gamma', partnerName: '小满', agentHandle: 'agent_ref_xiaoman', currentDraft: '下一笔新任务' });
    assert.equal(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]'), null);
    assert.equal((dom.window.document.querySelector('[data-testid="zhiyu-handoff-goal-input"]') as HTMLInputElement).value, '下一笔新任务');

    // === Case E: User edits draft to v2 (unsubmitted) while v1 is in flight -> late v1 receipt attaches strictly to v1, never to v2 ===
    await act(async () => { submitBtn().click(); });
    assert.equal(pendingCalls.length, 1);
    const gammaV1Call = pendingCalls.shift()!;
    const gammaGoalInput = dom.window.document.querySelector('[data-testid="zhiyu-handoff-goal-input"]') as HTMLInputElement;
    await act(async () => { setNativeValue(gammaGoalInput, '下一笔新任务（已改稿未提交）'); });
    await act(async () => {
      gammaV1Call.resolve(makeDeferredResult(gammaV1Call.payload, 'DEFERRED_BODY_OFFLINE'));
    });
    assert.equal(
      (dom.window.document.querySelector('[data-testid="zhiyu-handoff-goal-input"]') as HTMLInputElement).value,
      '下一笔新任务（已改稿未提交）',
      'late v1 receipt must not overwrite edited unsubmitted v2 draft',
    );
    assert.equal(
      dom.window.document.querySelector('[data-testid="zhiyu-handoff-inflight-brief"]')?.textContent,
      gammaV1Call.payload.handoffBriefText,
      'late v1 receipt must stay bound to v1 text, not v2',
    );
    assert.ok(dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]'));
    assert.equal(submitBtn().disabled, true, 'v2 must require explicit re-confirmation before sending as a new task');
  } finally {
    await act(async () => { root.unmount(); });
    await waitForExit();
  }
});

test('C1 ZhiyuWorkHandoffDialog binds unconfirmed requestId to submitted version across temporary edits, isolates late A receipt when B is confirmed, and prunes idle/settled scopes', async () => {
  const drafts: ZhiyuHandoffDrafts = {};
  const signal = new AbortController().signal;

  type DeferredCall = {
    readonly payload: ZhiyuHandoffSubmitPayload;
    readonly resolve: (value: ZhiyuHandoffSubmitResult) => void;
    readonly reject: (reason?: unknown) => void;
  };
  const submitted: ZhiyuHandoffSubmitPayload[] = [];
  const pendingCalls: DeferredCall[] = [];
  // Test double keyed by (agentHandle, requestId) mirroring bridge request identity;
  // Runtime server-side single-enqueue authority is covered by stage2_test.go.
  const dedupedSessions = new Map<string, { ref: string; brief: string }>();
  const createdRefs: string[] = [];
  let nextMode: ((payload: ZhiyuHandoffSubmitPayload) => Promise<ZhiyuHandoffSubmitResult>) | null = null;

  const settleAs = (
    payload: ZhiyuHandoffSubmitPayload,
    outcome: 'DEFERRED_BODY_OFFLINE' | 'ACCEPTED',
  ): ZhiyuHandoffSubmitResult => {
    const key = `${payload.agentHandle}::${payload.requestId}`;
    const existing = dedupedSessions.get(key);
    if (existing) {
      assert.equal(existing.brief, payload.handoffBriefText, 'reused requestId must keep identical brief text');
      return {
        outcome,
        receiver,
        resolvedWorkSessionRef: existing.ref,
        sessionKind: 'pc_work',
        ownerBodyKind: 'os.pc.workspace',
        routeReason: outcome === 'ACCEPTED' ? 'explicit_zhiyu_handoff' : 'body_offline_queued',
        deduplicated: true,
      };
    }
    const ref = `ws_retry_${createdRefs.length + 1}`;
    createdRefs.push(ref);
    dedupedSessions.set(key, { ref, brief: payload.handoffBriefText });
    return {
      outcome,
      receiver,
      resolvedWorkSessionRef: ref,
      sessionKind: 'pc_work',
      ownerBodyKind: 'os.pc.workspace',
      routeReason: outcome === 'ACCEPTED' ? 'explicit_zhiyu_handoff' : 'body_offline_queued',
      deduplicated: false,
    };
  };

  let senderScopeRef = 'acct_retry';
  host.__nimiZhiyuWorkHandoff = {
    saveDraft() {},
    async getSelectedReceiver() { return { senderScopeRef, selected }; },
    submit(payload) {
      submitted.push(payload);
      if (nextMode) {
        return nextMode(payload);
      }
      return new Promise<ZhiyuHandoffSubmitResult>((resolve, reject) => {
        pendingCalls.push({ payload, resolve, reject });
      });
    },
  };

  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);

  const renderDialog = async (props: {
    open: boolean;
    viewKey?: string | null;
    partnerName?: string;
    agentHandle?: string | null;
    currentDraft?: string;
    recentTopicHints?: readonly string[];
  }) => {
    senderScopeRef = props.viewKey ?? 'acct_retry';
    await act(async () => {
      root.render(React.createElement(handoff.ZhiyuWorkHandoffDialog, {
        open: props.open, signal, drafts,
        key: props.viewKey ?? 'acct_retry',
        conversationAnchorId: props.agentHandle ?? 'agent_ref_xiaoman',
        partnerName: props.partnerName ?? '小满',
        agentHandle: props.agentHandle === undefined ? 'agent_ref_xiaoman' : props.agentHandle,
        currentDraft: props.currentDraft ?? '整理版本发布清单',
        recentTopicHints: props.recentTopicHints ?? ['补充回归检查项'],
        onClose: () => {},
      }));
    });
  };

  const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = el instanceof dom.window.HTMLTextAreaElement
      ? dom.window.HTMLTextAreaElement.prototype
      : dom.window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    descriptor?.set?.call(el, value);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  };

  const submitBtn = () => dom.window.document.querySelector('[data-testid="zhiyu-handoff-submit"]') as HTMLButtonElement;

  try {
    // 0. Closed dialogs across partners/accounts allocate zero entries in handoffScopes.
    await renderDialog({ open: false, viewKey: 'acct_browse_1', agentHandle: 'agent_a' });
    await renderDialog({ open: false, viewKey: 'acct_browse_2', agentHandle: 'agent_b' });
    assert.equal((drafts.verified?.byConversation.size ?? 0), 0, 'closed dialogs must not allocate scope entries');

    // Open and close without edits/submissions -> pruned immediately.
    await renderDialog({ open: true, viewKey: 'acct_retry', agentHandle: 'agent_ref_xiaoman' });
    assert.equal((drafts.verified?.byConversation.size ?? 0), 1);
    await renderDialog({ open: false, viewKey: 'acct_retry', agentHandle: 'agent_ref_xiaoman' });
    assert.equal((drafts.verified?.byConversation.size ?? 0), 0, 'idle closed dialog scope must be pruned');

    // === Row 1: A unconfirmed -> direct retry A -> temporarily toggle point to B then revert to A (never submitting B) -> retry A ===
    await renderDialog({ open: true, viewKey: 'acct_retry', agentHandle: 'agent_ref_xiaoman' });

    // Submit #1 (A) -> IPC failure (no authoritative receipt).
    nextMode = async () => { throw new Error('IPC 临时断开'); };
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 1);
    const reqA = submitted[0].requestId;
    const briefA = submitted[0].handoffBriefText;
    assert.match(submitBtn().textContent ?? '', /重试同一版本/);

    // Submit #2 (direct retry A) -> returns UNSPECIFIED (still unconfirmed).
    nextMode = async () => ({
      outcome: 'UNSPECIFIED',
      receiver,
      resolvedWorkSessionRef: '',
      sessionKind: 'pc_work',
      ownerBodyKind: 'os.pc.workspace',
      routeReason: 'unknown',
      deduplicated: false,
    });
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 2);
    assert.equal(submitted[1].handoffBriefText, briefA);
    assert.equal(submitted[1].requestId, reqA, 'direct retry of unconfirmed A must reuse original requestId');

    // Temporarily toggle a point ON (draft becomes B, NEVER submitted), then toggle OFF (draft returns to A).
    const pointCheckbox = dom.window.document.querySelector('fieldset input[type="checkbox"]') as HTMLInputElement;
    assert.ok(pointCheckbox);
    assert.equal(pointCheckbox.checked, false);
    await act(async () => { pointCheckbox.click(); });
    assert.equal(pointCheckbox.checked, true);
    assert.ok(
      dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]'),
      'editing away from unconfirmed A must require explicit re-confirmation before sending B',
    );
    assert.equal(submitBtn().disabled, true);

    // Revert draft back to A without ever submitting B -> re-confirmation disappears & CTA returns to retrying A.
    await act(async () => { pointCheckbox.click(); });
    assert.equal(pointCheckbox.checked, false);
    assert.equal(dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]'), null);
    assert.equal(submitBtn().disabled, false);
    assert.match(submitBtn().textContent ?? '', /重试同一版本/);

    // Submit #3 (reverted back to A) -> MUST reuse the EXACT SAME payload A and reqA!
    nextMode = async (p) => settleAs(p, 'ACCEPTED');
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 3);
    assert.equal(submitted[2].handoffBriefText, briefA, 'reverted draft must match original brief A');
    assert.equal(submitted[2].requestId, reqA, 'all three identical-payload calls for A must share one requestId');
    assert.deepEqual(createdRefs, ['ws_retry_1']);

    // Closing dialog AFTER seeing ACCEPTED prunes the completed scope immediately.
    assert.ok(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"][data-outcome="ACCEPTED"]'));
    await renderDialog({ open: false, viewKey: 'acct_retry', agentHandle: 'agent_ref_xiaoman' });
    assert.equal((drafts.verified?.byConversation.size ?? 0), 0, 'settled scope with seen ACCEPTED receipt must be pruned on close');

    // === Row 2: Submit A (pending), confirm & submit distinct version B (new requestId), then A's receipt arrives BEFORE B settles ===
    nextMode = null;
    await renderDialog({ open: true, viewKey: 'acct_row2', agentHandle: 'agent_ref_xiaoman', currentDraft: '版本 A 目标' });
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 4);
    const pendingReqA = submitted[3].requestId;
    assert.equal(pendingCalls.length, 1);

    // Edit to B, explicitly re-confirm, and submit B while A is still pending.
    const goalInput = dom.window.document.querySelector('[data-testid="zhiyu-handoff-goal-input"]') as HTMLInputElement;
    await act(async () => { setNativeValue(goalInput, '版本 B 目标（已确认新版本）'); });
    const reconfirm = dom.window.document.querySelector('[data-testid="zhiyu-handoff-reconfirm-checkbox"]') as HTMLInputElement;
    assert.ok(reconfirm);
    await act(async () => { reconfirm.click(); });
    await act(async () => { submitBtn().click(); });
    assert.equal(submitted.length, 5);
    const pendingReqB = submitted[4].requestId;
    assert.notEqual(pendingReqB, pendingReqA, 'confirmed version B must mint a fresh requestId');
    assert.equal(pendingCalls.length, 2);

    const [callA, callB] = [pendingCalls.shift()!, pendingCalls.shift()!];

    // Late A receipt arrives BEFORE B settles -> must belong to A only and must NOT overwrite B's awaiting state or B's draft!
    const lateReceiptA = settleAs(callA.payload, 'DEFERRED_BODY_OFFLINE');
    assert.equal(lateReceiptA.resolvedWorkSessionRef, 'ws_retry_2');
    await act(async () => { callA.resolve(lateReceiptA); });
    const awaitingB = dom.window.document.querySelector('[data-testid="zhiyu-handoff-awaiting"]');
    assert.ok(awaitingB, 'B must remain awaiting its own receipt after late A receipt arrives');
    assert.equal(awaitingB?.getAttribute('data-request-id'), pendingReqB);
    assert.equal((dom.window.document.querySelector('[data-testid="zhiyu-handoff-goal-input"]') as HTMLInputElement).value, '版本 B 目标（已确认新版本）');
    assert.equal(dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"]'), null, 'late A receipt must not render as B receipt');

    // Now B settles -> B's own ACCEPTED receipt (ws_retry_3) and draft B are shown accurately.
    await act(async () => { callB.resolve(settleAs(callB.payload, 'ACCEPTED')); });
    const receiptB = dom.window.document.querySelector('[data-testid="zhiyu-handoff-receipt"][data-outcome="ACCEPTED"]');
    assert.ok(receiptB);
    assert.match(receiptB.textContent ?? '', /ws_retry_3/);
    assert.doesNotMatch(receiptB.textContent ?? '', /ws_retry_2/);
    assert.equal((dom.window.document.querySelector('[data-testid="zhiyu-handoff-goal-input"]') as HTMLInputElement).value, '版本 B 目标（已确认新版本）');
  } finally {
    await act(async () => { root.unmount(); });
    await waitForExit();
  }
});
