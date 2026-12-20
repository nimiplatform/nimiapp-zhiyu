import { recallDesktopDisplay, requestDesktopDisplay } from '@nimiplatform/kit/features/avatar/headless';
import type { NimiLocalAppClient, NimiDisplaySelection } from '@nimiplatform/sdk/app';
import type { ZhiyuEvidence } from '../app/evidence';
import { projectZhiyuAvatarLaunchAction, receiverName, supportsWork } from './avatar-launch';

export interface ZhiyuAvatarLaunchResult {
  readonly state: 'opened' | 'blocked';
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly message: string;
  readonly englishMessage?: string;
  readonly awaitingRelease?: () => Promise<boolean>;
}
export type DisplayPrompt =
  | { readonly step: 'choose'; readonly selection: NimiDisplaySelection; readonly refresh: () => Promise<NimiDisplaySelection> }
  | { readonly step: 'confirm'; readonly selection: NimiDisplaySelection };
export interface DisplayRequest {
  readonly evidence: ZhiyuEvidence;
  readonly prompt: (input: DisplayPrompt) => Promise<string | null>;
  readonly isCurrent: () => boolean;
  readonly signal?: AbortSignal;
}

function unavailable(state: string): ZhiyuAvatarLaunchResult {
  const messages: Record<string, [string, string]> = {
    unavailable: ['这台电脑没有可用的形象应用。请在 Nimi Home 的应用列表中检查。', 'No display App is available on this PC. Check Apps in Nimi Home.'],
    unsupported: ['这个应用不支持当前作品，请选择其他应用或更换作品。', 'This App does not support the current appearance. Choose another App or appearance.'],
    'invalid-work': ['作品缺失或损坏，请在形象设置中重新选择。', 'The appearance is missing or damaged. Choose another in appearance settings.'],
    timeout: ['还没有看到桌面窗口，请检查应用后重试。', 'The window has not appeared. Check the display App and try again.'],
    idle: ['窗口仍然隐藏，请检查桌面应用。', 'The window is still hidden. Check the display App.'],
    released: ['原窗口已关闭或切换，请重新选择应用。', 'The previous window closed or changed. Choose an App again.'],
    cancelled: ['已取消这次展示。', 'Display canceled.'],
    rejected: ['应用未能加载这件作品。', 'The App could not load this appearance.'],
  };
  const [message, englishMessage] = messages[state] ?? ['还没有看到伙伴，请检查桌面应用。', 'Check the display App to see whether your companion appeared.'];
  return {
    state: 'blocked',
    reasonCode: 'zhiyu-display-' + state,
    actionHint: state === 'invalid-work' || state === 'unsupported' ? 'review_work' : 'check_display_app',
    message, englishMessage,
  };
}

// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.r011
// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.r012
export async function launchZhiyuAvatar(
  embodiment: NimiLocalAppClient['embodiment'], input: DisplayRequest,
): Promise<ZhiyuAvatarLaunchResult> {
  const { evidence, prompt, isCurrent, signal } = input;
  const { agentHandle, conversationAnchorId } = evidence.conversation;
  if (!isCurrent() || !agentHandle || !conversationAnchorId || projectZhiyuAvatarLaunchAction(evidence).state !== 'ready') {
    return unavailable('cancelled');
  }
  const target = { agentHandle, conversationAnchorId };
  const read = () => embodiment.request({ action: 'list', ...target });
  let selection = await read();
  if (!isCurrent()) return unavailable('cancelled');
  if (!selection.receivers.length) return unavailable('unavailable');
  if (!selection.receivers.some(receiver => supportsWork(selection, receiver))) return unavailable('unsupported');
  let choosing = selection.receivers.length > 1;
  const receiverRef = choosing ? await prompt({
    step: 'choose',
    selection,
    refresh: async () => {
      if (!choosing || !isCurrent()) return selection;
      const latest = await read();
      if (choosing && isCurrent()) selection = latest;
      return selection;
    },
  }) : selection.receivers[0]!.receiverRef;
  choosing = false;
  if (!isCurrent() || !receiverRef) return unavailable('cancelled');
  const chosen = selection.receivers.find(r => r.receiverRef === receiverRef);
  if (!chosen) return unavailable('released');
  if (!supportsWork(selection, chosen)) return unavailable('unsupported');
  const recall = receiverRef === selection.currentReceiver;
  const destination = { ...target, receiverRef };
  const result = recall
    ? await recallDesktopDisplay(embodiment, destination, { signal })
    : await requestDesktopDisplay(embodiment, destination, async candidate => {
      const recipient = candidate.receivers.find(item => item.receiverRef === receiverRef);
      if (!isCurrent() || candidate.receiverRef !== receiverRef || !recipient || !supportsWork(candidate, recipient)) return false;
      const confirmed = await prompt({ step: 'confirm', selection: candidate });
      return confirmed === receiverRef && isCurrent();
    }, { signal });
  if (!isCurrent() || signal?.aborted) return unavailable('cancelled');
  if (recall && result.state === 'unavailable') return unavailable('released');
  if (result.state !== 'visible' && result.state !== 'visible-awaiting-release') return unavailable(result.state);
  // A list after recall can name a different preference in receiverRef.
  if ((recall ? result.currentReceiver : result.receiverRef) !== receiverRef) return unavailable('released');
  const displayLabel = receiverName(selection, chosen);
  if (result.state === 'visible-awaiting-release') {
    return { state: 'opened', reasonCode: 'zhiyu-display-visible-awaiting-release', actionHint: '',
      englishMessage: `${displayLabel} is showing your companion. Automatic playback is paused until the previous window confirms it stopped. Replies received while waiting will not play later.`,
      message: displayLabel + ' 已显示伙伴。切换时原窗口尚未确认停止播放，自动播报暂停。等待期间的回复不会补播。',
      awaitingRelease: async () => {
        const latest = await read();
        return latest.currentReceiver === receiverRef &&
          (latest.state === 'visible-awaiting-release' || latest.state === 'recalling');
      },
    };
  }
  return { state: 'opened', reasonCode: 'zhiyu-display-visible', actionHint: '',
    englishMessage: `${recall ? 'Restored' : 'Showing'} your companion in ${displayLabel}${result.canPlay ? '' : ' without sound'}.`,
    message: `已在 ${displayLabel} ${result.canPlay ? '' : '静默'}${recall ? '唤回' : '显示'}伙伴。` };
}
