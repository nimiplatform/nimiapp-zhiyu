import {
  openDesktopIntent,
  type NimiDesktopOpenRendererRequest,
  type NimiDesktopOpenResult,
} from '@nimiplatform/kit/shell/renderer/bridge';
import type { NimiDesktopOpenIntent } from '@nimiplatform/kit/core/desktop-open';
import type { NimiShellLocale } from '@nimiplatform/app-shell';

export const ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_ACTION = 'desktop_open_select_partner' as const;
export const ZHIYU_DESKTOP_OPEN_RUNTIME_SETTINGS_ACTION = 'desktop_open_runtime_settings' as const;

export const ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_REQUEST = {
  intent: zhiyuDesktopOpenIntentForProductGap({
    stage: 'agent-required',
    actionHint: ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_ACTION,
  }) ?? {
    kind: 'open-partners',
  },
} satisfies NimiDesktopOpenRendererRequest;

export const ZHIYU_DESKTOP_OPEN_RUNTIME_SETTINGS_REQUEST = {
  intent: {
    kind: 'open-runtime-config',
    page: 'models',
    action: 'install-model',
  },
} satisfies NimiDesktopOpenRendererRequest;

export type ZhiyuDesktopOpenProductGapInput = {
  readonly stage?: string | null;
  readonly reasonCode?: string | null;
  readonly actionHint?: string | null;
};

export type ZhiyuDesktopOpenActionResult = {
  readonly state: 'accepted' | 'rejected' | 'failed';
  readonly actionId: typeof ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_ACTION;
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly message: string;
};

export type ZhiyuDesktopOpenIntentInvoker = (
  request: NimiDesktopOpenRendererRequest,
) => Promise<NimiDesktopOpenResult>;

export function zhiyuDesktopOpenIntentForProductGap(
  input: ZhiyuDesktopOpenProductGapInput,
): NimiDesktopOpenIntent | null {
  const stage = normalizeText(input.stage);
  const reasonCode = normalizeText(input.reasonCode);
  const actionHint = normalizeText(input.actionHint);
  if (
    actionHint === ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_ACTION
      || stage === 'source-required'
      || stage === 'agent-required'
      || reasonCode.includes('local-agent')
  ) {
    return {
      kind: 'open-partners',
    };
  }
  return null;
}

export async function requestZhiyuDesktopOpenRuntimeSettings(
  invokeDesktopOpenIntent: ZhiyuDesktopOpenIntentInvoker = openDesktopIntent,
): Promise<NimiDesktopOpenResult> {
  return invokeDesktopOpenIntent(ZHIYU_DESKTOP_OPEN_RUNTIME_SETTINGS_REQUEST);
}

export async function requestZhiyuDesktopOpenApps(
  invokeDesktopOpenIntent: ZhiyuDesktopOpenIntentInvoker = openDesktopIntent,
): Promise<void> {
  const result = await invokeDesktopOpenIntent({ intent: { kind: 'open-apps' } });
  if (result.status !== 'accepted') throw new Error(result.reasonCode);
}

export async function requestZhiyuDesktopOpenSelectPartner(
  invokeDesktopOpenIntent: ZhiyuDesktopOpenIntentInvoker = openDesktopIntent,
  language: NimiShellLocale = 'zh',
): Promise<ZhiyuDesktopOpenActionResult> {
  try {
    const result = await invokeDesktopOpenIntent(ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_REQUEST);
    if (result.status === 'accepted') {
      return {
        state: 'accepted',
        actionId: ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_ACTION,
        reasonCode: 'desktop-open-accepted',
        actionHint: 'wait_for_desktop_partners',
        message: language === 'en'
          ? 'Nimi Home received your request. Choose a companion in Chat and Contacts.'
          : 'Nimi Home 已接收请求，请在「聊天与联系人」的伙伴列表中选择伙伴。',
      };
    }
    return projectRejectedDesktopOpenResult(result, language);
  } catch (error) {
    return projectDesktopOpenFailure(error, language);
  }
}

function projectRejectedDesktopOpenResult(
  result: Extract<NimiDesktopOpenResult, { readonly status: 'rejected' }>,
  language: NimiShellLocale,
): ZhiyuDesktopOpenActionResult {
  return {
    state: 'rejected',
    actionId: ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_ACTION,
    reasonCode: result.reasonCode,
    actionHint: result.actionHint,
    message: desktopOpenReasonCopy(result.reasonCode, language),
  };
}

function projectDesktopOpenFailure(error: unknown, language: NimiShellLocale): ZhiyuDesktopOpenActionResult {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const reasonCode = normalizeText(record.reasonCode) || 'desktop-open-host-unavailable';
  const actionHint = normalizeText(record.actionHint) || 'check_desktop_runtime_bridge';
  return {
    state: 'failed',
    actionId: ZHIYU_DESKTOP_OPEN_SELECT_PARTNER_ACTION,
    reasonCode,
    actionHint,
    message: desktopOpenReasonCopy(reasonCode, language),
  };
}

function desktopOpenReasonCopy(reasonCode: string, language: NimiShellLocale): string {
  const en = language === 'en';
  switch (reasonCode) {
    case 'desktop-open-desktop-not-running':
      return en ? 'Open Nimi Home, then choose a companion in Chat and Contacts.'
        : '请先打开 Nimi Home，再前往「聊天与联系人」的伙伴列表选择伙伴。';
    case 'desktop-open-desktop-not-ready':
      return en ? 'Nimi Home is still loading. Try again in a moment.' : 'Nimi Home 正在加载，请稍后重试。';
    case 'desktop-open-host-unavailable':
    case 'renderer-standard-shell-host-unavailable':
      return en ? 'Open Chat and Contacts in Nimi Home to choose an existing companion. To meet someone new, use Discover characters in Zhiyu.'
        : '当前环境无法自动打开 Nimi Home。请手动前往「聊天与联系人」的伙伴列表选择已有伙伴。想认识新角色，可直接使用织羽的「发现角色」。';
    case 'desktop-open-bridge-auth-failed':
      return en ? 'Could not verify the connection to Nimi Home. Restart Nimi Home and try again.'
        : 'Nimi Home 连接校验失败，请重启 Nimi Home 后重试。';
    case 'desktop-open-intent-invalid':
    case 'desktop-open-target-unsupported':
      return en ? 'This page can’t open automatically here. Open Chat and Contacts in Nimi Home to choose a companion.'
        : '当前环境不支持自动打开目标页面。请手动前往 Nimi Home「聊天与联系人」的伙伴列表。';
    default:
      return en ? 'Could not open Nimi Home. Open Chat and Contacts there to choose a companion.'
        : '暂时无法自动打开 Nimi Home。请手动前往「聊天与联系人」的伙伴列表。';
  }
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}
