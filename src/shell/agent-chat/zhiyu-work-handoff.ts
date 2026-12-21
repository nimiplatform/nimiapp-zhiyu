import type { NimiShellLocale } from '@nimiplatform/app-shell';
import type { ZhiyuHandoffSubmitPayload, ZhiyuWorkHandoffBridge } from '../../renderer/work-handoff.js';
import { handoffCopy } from './handoff-copy.js';

export interface ZhiyuHandoffBriefPoint {
  readonly id: string;
  readonly text: string;
  readonly selected: boolean;
  readonly edited?: boolean;
}

export interface ZhiyuHandoffBriefDraft {
  readonly partnerName: string;
  readonly goal: string;
  readonly points: readonly ZhiyuHandoffBriefPoint[];
  readonly extraNotes: string;
  readonly stayedInZhiyuNotice: string;
}

export const MAX_HANDOFF_BRIEF_CHARS = 4000;
export const MAX_HANDOFF_TEXT_CHARS = 2000;

export function countUnicodeCodePoints(value: string): number {
  return Array.from(value).length;
}

export function sliceUnicodeCodePoints(value: string, maxCodePoints: number): string {
  return Array.from(value).slice(0, maxCodePoints).join('');
}

export function hasZhiyuWorkHandoffBridge(injectedBridge?: ZhiyuWorkHandoffBridge): boolean {
  const bridge = injectedBridge ?? (typeof window !== 'undefined' ? window.__nimiZhiyuWorkHandoff : undefined);
  return Boolean(bridge && typeof bridge.getSelectedReceiver === 'function'
    && typeof bridge.saveDraft === 'function' && typeof bridge.submit === 'function');
}

export function formatHandoffBriefPreview(input: {
  readonly briefLanguage?: NimiShellLocale;
  readonly goal: string;
  readonly points: readonly ZhiyuHandoffBriefPoint[];
  readonly extraNotes?: string;
}): string {
  const goal = input.goal.trim();
  const checkedPoints = input.points
    .filter((pt) => pt.selected && pt.text.trim().length > 0)
    .map((pt) => pt.text.trim());
  const notes = (input.extraNotes ?? '').trim();

  const lines: string[] = [];
  const en = input.briefLanguage === 'en';
  if (goal) {
    lines.push(en ? `Goal: ${goal}` : `任务目标：${goal}`);
  }
  if (checkedPoints.length > 0) {
    lines.push(en ? 'Key points:' : '交接要点：');
    for (const point of checkedPoints) {
      lines.push(`- ${point}`);
    }
  }
  if (notes) {
    lines.push(en ? `Notes: ${notes}` : `补充说明：${notes}`);
  }
  return lines.join('\n');
}

function randomRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `zhiyu-handoff-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Builds an editable, opt-in handoff brief draft for transferring a concrete work goal from
 * Zhiyu (pure companion) to the selected PC work app without ever dumping raw chat transcripts.
 * @nimi-authority: rule.nimi.zhiyu.local-partner-surface.harness-brief-handoff
 */
export function buildEditableHandoffBriefDraft(input: {
  readonly language?: NimiShellLocale;
  readonly partnerName: string;
  readonly currentDraft?: string;
  readonly recentTopicHints?: readonly string[];
}): ZhiyuHandoffBriefDraft {
  const goal = sliceUnicodeCodePoints((input.currentDraft ?? '').trim(), 300);
  const points: ZhiyuHandoffBriefPoint[] = [];
  const seen = new Set<string>();
  for (const raw of input.recentTopicHints ?? []) {
    const cleaned = sliceUnicodeCodePoints(raw.replace(/\s+/gu, ' ').trim(), 140);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    points.push({
      id: `pt-${points.length + 1}`,
      text: cleaned,
      selected: false,
    });
    if (points.length >= 5) break;
  }
  return {
    partnerName: input.partnerName.trim() || (input.language === 'en' ? 'Current companion' : '当前伙伴'),
    goal,
    points,
    extraNotes: '',
    stayedInZhiyuNotice: handoffCopy[input.language ?? 'zh'].privacy,
  };
}

/**
 * Composes the strict controlled payload sent to Runtime RouteAndSubmitInput.
 * Only checked & user-edited fields enter `handoffBriefText`; raw companion transcripts are never included.
 */
export function composeHandoffBriefPayload(input: {
  readonly briefLanguage?: NimiShellLocale;
  readonly language?: NimiShellLocale;
  readonly agentHandle: string;
  readonly confirmedHandoffReceiverRef: string;
  readonly goal: string;
  readonly points: readonly ZhiyuHandoffBriefPoint[];
  readonly extraNotes?: string;
  readonly requestId?: string;
}): ZhiyuHandoffSubmitPayload {
  const en = input.language === 'en';
  const agentHandle = input.agentHandle.trim();
  if (!agentHandle) {
    throw new Error(en ? 'Choose a companion before sending a brief.' : '请先选择一位本地伙伴后再转交电脑工作台。');
  }
  const goal = input.goal.trim();
  const checkedPoints = input.points
    .filter((pt) => pt.selected && pt.text.trim().length > 0)
    .map((pt) => pt.text.trim());
  const notes = (input.extraNotes ?? '').trim();

  if (!goal && checkedPoints.length === 0 && !notes) {
    throw new Error(en ? handoffCopy.en.empty : '请填写要交给电脑工作应用办理的目标，或至少勾选一条简报要点。');
  }

  const handoffBriefText = formatHandoffBriefPreview({ goal, points: input.points, extraNotes: notes, briefLanguage: input.briefLanguage });
  const briefCodePoints = countUnicodeCodePoints(handoffBriefText);
  if (briefCodePoints > MAX_HANDOFF_BRIEF_CHARS) {
    throw new Error(
      en ? `Shorten the brief from ${briefCodePoints} to ${MAX_HANDOFF_BRIEF_CHARS} characters or fewer.`
        : `简报内容超过 ${MAX_HANDOFF_BRIEF_CHARS} 字上限（当前 ${briefCodePoints} 字），请精简后再提交。`,
    );
  }
  const text = goal || checkedPoints[0] || notes;
  const textCodePoints = countUnicodeCodePoints(text);
  if (textCodePoints > MAX_HANDOFF_TEXT_CHARS) {
    throw new Error(
      en ? `Shorten the goal or first item from ${textCodePoints} to ${MAX_HANDOFF_TEXT_CHARS} characters or fewer.`
        : `任务目标或首条内容超过 ${MAX_HANDOFF_TEXT_CHARS} 字上限（当前 ${textCodePoints} 字），请精简后再提交。`,
    );
  }

  return {
    agentHandle,
    confirmedHandoffReceiverRef: input.confirmedHandoffReceiverRef,
    requestId: input.requestId?.trim() || randomRequestId(),
    text,
    handoffBriefText,
  };
}

declare global {
  interface Window {
    readonly __nimiZhiyuWorkHandoff?: ZhiyuWorkHandoffBridge;
  }
}

export async function submitZhiyuWorkHandoff(
  payload: ZhiyuHandoffSubmitPayload,
  injectedBridge?: ZhiyuWorkHandoffBridge,
  language: NimiShellLocale = 'zh',
): ReturnType<ZhiyuWorkHandoffBridge['submit']> {
  const bridge = injectedBridge ?? (typeof window !== 'undefined' ? window.__nimiZhiyuWorkHandoff : undefined);
  if (!bridge || typeof bridge.submit !== 'function') {
    throw new Error(language === 'en'
      ? 'Zhiyu can’t reach the work handoff service on your PC. Open Zhiyu from Nimi Home and reconnect.'
      : '当前织羽运行环境未连接本机任务移交服务，请先在 Nimi Home 中启动并保持连接。');
  }
  return bridge.submit(payload);
}
