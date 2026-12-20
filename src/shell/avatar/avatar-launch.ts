import {
  formatDisplayReceiverName,
  preferredDisplayReceiverRef,
  supportsDisplayAppearance,
  type DisplayReceiver,
} from '@nimiplatform/kit/features/avatar/headless';
import type { NimiDisplaySelection } from '@nimiplatform/sdk/app';
import type { NimiShellLocale } from '@nimiplatform/app-shell';
import type { ZhiyuEvidence } from '../app/evidence';

export type ZhiyuAvatarLaunchAction = Readonly<{
  state: 'hidden' | 'blocked' | 'ready';
  reasonCode: string;
}>;

export function projectZhiyuAvatarLaunchAction(evidence: ZhiyuEvidence): ZhiyuAvatarLaunchAction {
  const { agentHandle, conversationAnchorId, ready } = evidence.conversation;
  if (!ready || !agentHandle || !conversationAnchorId || !evidence.localAgent.ready
    || evidence.localAgent.agentHandle !== agentHandle) {
    return { state: 'hidden', reasonCode: 'zhiyu-display-current-partner-required' };
  }
  if (evidence.runtime.transport !== 'electron-ipc') {
    return { state: 'blocked', reasonCode: 'zhiyu-display-desktop-required' };
  }
  return { state: 'ready', reasonCode: 'zhiyu-display-available' };
}

type Receiver = DisplayReceiver;
export function displayMaterial(selection: NimiDisplaySelection, language: NimiShellLocale = 'zh'): string {
  const en = language === 'en';
  switch (selection.format) {
    case 'self': return en ? 'The App uses its own avatar. No model file is sent' : '使用应用自带形象，无需发送模型文件';
    case 'glb': return en ? 'the GLB avatar with embedded animations' : 'GLB 形象（内含动画）';
    case 'image': return en ? 'the still image' : '静态图片';
    case 'live2d': return en ? 'the Live2D model and its dependencies' : 'Live2D 模型与依赖';
    default: return en
      ? `the ${selection.format.toUpperCase()} avatar${selection.hasMotion ? ' and its motion files (VRMA)' : ''}`
      : selection.format.toUpperCase() + ' 形象' + (selection.hasMotion ? '和配套动作（VRMA）' : '');
  }
}

export const supportsWork = supportsDisplayAppearance;

export const receiverName = formatDisplayReceiverName;

export function receiverSource(receiver: Receiver, language: NimiShellLocale = 'zh'): string {
  const en = language === 'en';
  switch (receiver.source) {
    case 'verified': return en ? 'App catalog' : '应用目录';
    case 'user_imported': return en ? 'Local install' : '本地安装';
    case 'local_development': return en ? 'Development' : '开发版';
    default: return receiver.source;
  }
}

export function receiverAccess(receiver: Receiver, language: NimiShellLocale = 'zh'): string {
  const mode = language === 'en' ? (receiver.interactive ? 'Chat enabled' : 'Display only')
    : (receiver.interactive ? '可聊天' : '仅展示');
  return [receiverSource(receiver, language), mode].join(' · ');
}

export const displayChoice = preferredDisplayReceiverRef;
