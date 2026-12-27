import {
  AlertTriangle,
  Briefcase,
  Lightbulb,
  Monitor,
  SlidersHorizontal,
  UserRound,
  X,
} from 'lucide-react';
import { conversationCopy } from './conversation-copy.js';
import { useZhiyuCopy } from '../../production/locale.js';
import { ZhiyuPartnerAvatarCard } from './ZhiyuPartnerAvatarCard';
import type { NimiLocalAppAgentHandle, NimiLocalAppAgentIntroductionClient } from '@nimiplatform/sdk/app';
import type { ZhiyuEvidence } from '../app/evidence';
import type { ZhiyuAvatarLaunchAction } from '../avatar/avatar-launch';
import type { ZhiyuAvatarLaunchFeedback } from '../avatar/avatar-launch-feedback';
import { partnerInitial } from './ZhiyuAgentChatLabels';
import { agentConfigurationErrorMessage } from './agent-configuration-error';

export function behaviorModeTitle(mode: 'off' | 'low' | 'medium' | 'high') {
  if (mode === 'low') {
    return '低';
  }
  if (mode === 'medium') {
    return '平衡';
  }
  if (mode === 'high') {
    return '活跃';
  }
  return '关闭';
}

export function behaviorModeSubtitle(mode: 'off' | 'low' | 'medium' | 'high') {
  if (mode === 'low') {
    return '少量主动';
  }
  if (mode === 'medium') {
    return '每日节奏';
  }
  if (mode === 'high') {
    return '高频参与';
  }
  return '只在被对话时回应';
}

export function ComposerAvatarButton({
  currentPartnerName,
  currentPartnerAvatarUrl,
  hasCurrentPartner,
  hasLocalPartners = false,
  canDiscover = false,
  onDiscover,
  agentHandle,
  readIntroduction,
  onOpenPartner,
}: {
  readonly agentHandle: NimiLocalAppAgentHandle | null;
  readonly readIntroduction: NimiLocalAppAgentIntroductionClient['getIntroduction'];
  readonly onOpenPartner: (section: 'overview' | 'cognition' | 'appearance') => void;
  readonly currentPartnerName: string;
  readonly currentPartnerAvatarUrl: string | null;
  readonly hasCurrentPartner: boolean;
  readonly hasLocalPartners?: boolean;
  readonly canDiscover?: boolean;
  readonly onDiscover?: () => void;
}) {
  const { copy } = useZhiyuCopy();
  const canRouteToDiscover = !hasCurrentPartner && !hasLocalPartners && canDiscover && Boolean(onDiscover);
  const disabled = !hasCurrentPartner && !canRouteToDiscover;
  const label = hasCurrentPartner
    ? copy.profile(currentPartnerName)
    : canRouteToDiscover
      ? copy.discover
      : hasLocalPartners
        ? copy.selectFirst
        : copy.addProfile;
  const title = hasCurrentPartner
    ? copy.profile(currentPartnerName)
    : canRouteToDiscover
      ? copy.discoverFirst
      : hasLocalPartners
        ? copy.chooseProfile
        : copy.addProfile;
  const button = (
    <button
      type="button"
      className="zhiyu-home__composer-avatar"
      aria-label={label}
      title={title}
      disabled={disabled}
      data-zhiyu-composer-avatar-action={hasCurrentPartner ? 'partner' : canRouteToDiscover ? 'discover' : 'disabled'}
      onClick={canRouteToDiscover ? onDiscover : undefined}
    >
      {!hasCurrentPartner ? <UserRound size={18} aria-hidden="true" /> : currentPartnerAvatarUrl ? (
        <img
          src={currentPartnerAvatarUrl}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
        />
      ) : partnerInitial(currentPartnerName)}
    </button>
  );
  return hasCurrentPartner && agentHandle ? <ZhiyuPartnerAvatarCard agentHandle={agentHandle} name={currentPartnerName}
    avatarUrl={currentPartnerAvatarUrl} placement="composer" readIntroduction={readIntroduction} onOpen={onOpenPartner}>{button}</ZhiyuPartnerAvatarCard> : button;
}

export function ComposerModeTools({
  avatarLaunchAction,
  avatarLaunchPending = false,
  hasCurrentPartner = true,
  hasLocalPartners = false,
  onAvatarLaunch,
  onOpenAppearance,
  onOpenBehavior,
  onOpenWorkHandoff,
}: {
  readonly avatarLaunchAction: ZhiyuAvatarLaunchAction;
  readonly avatarLaunchPending?: boolean;
  readonly hasCurrentPartner?: boolean;
  readonly hasLocalPartners?: boolean;
  readonly onAvatarLaunch?: () => void;
  readonly onOpenAppearance: () => void;
  readonly onOpenBehavior: () => void;
  readonly onOpenWorkHandoff?: () => void;
}) {
  const avatarReady = hasCurrentPartner && avatarLaunchAction.state === 'ready' && Boolean(onAvatarLaunch);
  const { copy, language } = useZhiyuCopy();
  const avatarLabel = !hasCurrentPartner
    ? hasLocalPartners ? copy.selectAppearance : copy.addAppearance
    : avatarLaunchPending
      ? conversationCopy[language].displayOpening
      : avatarReady
        ? copy.showOnDesktop
        : copy.appearance;
  const proactiveLabel = hasCurrentPartner ? copy.contact : hasLocalPartners ? copy.selectContact : copy.addContact;
  return (
    <>
      <button
        type="button"
        aria-label={avatarLabel}
        title={avatarLabel}
        disabled={!hasCurrentPartner || avatarLaunchPending}
        aria-busy={hasCurrentPartner && avatarLaunchPending}
        data-zhiyu-composer-tool="avatar"
        data-zhiyu-avatar-launch-entry={avatarLaunchAction.state}
        data-zhiyu-avatar-launch-reason={avatarLaunchAction.reasonCode}
        onClick={() => {
          if (!hasCurrentPartner) {
            return;
          }
          if (avatarReady && onAvatarLaunch) {
            onAvatarLaunch();
            return;
          }
          onOpenAppearance();
        }}
      >
        <Monitor size={16} aria-hidden="true" />
      </button>
      <span
        aria-hidden="true"
        data-zhiyu-composer-toolbar-divider="true"
        className="mx-0.5 h-4 w-px bg-[var(--nimi-border-subtle)]"
      />
      <button
        type="button"
        aria-label={proactiveLabel}
        title={proactiveLabel}
        disabled={!hasCurrentPartner}
        data-zhiyu-composer-tool="proactive"
        onClick={hasCurrentPartner ? onOpenBehavior : undefined}
      >
        <Lightbulb size={16} aria-hidden="true" />
      </button>
      {onOpenWorkHandoff ? (
        <>
          <span
            aria-hidden="true"
            className="mx-0.5 h-4 w-px bg-[var(--nimi-border-subtle)]"
          />
          <button
            type="button"
            aria-label={copy.handoff}
            title={copy.handoff}
            data-zhiyu-composer-tool="work-handoff"
            onClick={onOpenWorkHandoff}
          >
            <Briefcase size={16} aria-hidden="true" />
          </button>
        </>
      ) : null}
    </>
  );
}

export function AvatarLaunchNotice({ feedback, onRetry, onOpenAppearance, onOpenNimi, onOpenApps, onDismiss }: {
  readonly feedback: ZhiyuAvatarLaunchFeedback;
  readonly onRetry?: () => void;
  readonly onOpenAppearance: () => void;
  readonly onOpenNimi?: () => void;
  readonly onOpenApps?: () => void;
  readonly onDismiss?: () => void;
}) {
  const { language } = useZhiyuCopy();
  const chatCopy = conversationCopy[language];
  const result = feedback.state === 'settled' ? feedback.result : null;
  const cancelled = result?.reasonCode === 'zhiyu-display-cancelled';
  const failed = result?.state === 'blocked' && !cancelled;
  const checkNimi = failed && result.actionHint !== 'review_work';
  const message = language === 'en' ? result?.englishMessage ?? chatCopy.checkConnection : result?.message;
  const title = !result ? chatCopy.displayOpening : cancelled ? chatCopy.displayCancelled : failed ? chatCopy.displayFailed : message;
  return <section className="zhiyu-avatar-launch-notice" data-zhiyu-avatar-feedback={!result ? 'pending' : failed ? 'failed' : cancelled ? 'cancelled' : 'opened'}>
    <div className="zhiyu-avatar-launch-notice__heading">
      <strong role={failed ? 'alert' : 'status'}>{title}</strong>
      {result && onDismiss ? <button type="button" aria-label={chatCopy.dismissDisplay} title={chatCopy.dismissDisplay} onClick={onDismiss}><X size={16} aria-hidden="true" /></button> : null}
    </div>
    {failed ? <>
      <p>{result.reasonCode.startsWith('zhiyu-display-') ? message : chatCopy.checkConnection}</p>
      <div className="zhiyu-avatar-launch-notice__actions">
        {onRetry ? <button type="button" onClick={onRetry}>{chatCopy.retryDisplay}</button> : null}
        {result.reasonCode === 'zhiyu-display-unavailable' ? (
          onOpenApps ? <button type="button" onClick={onOpenApps}>{chatCopy.openApps}</button> : null
        ) : checkNimi ? (
          onOpenNimi ? <button type="button" onClick={onOpenNimi}>{chatCopy.checkNimi}</button> : null
        ) : (
          <button type="button" onClick={onOpenAppearance}>{chatCopy.appearanceSettings}</button>
        )}
      </div>
      <details><summary>{chatCopy.details}</summary><p>{result.reasonCode}</p><p>{result.message}</p><p>{result.actionHint}</p></details>
    </> : null}
  </section>;
}

export function ComposerAgentCenterButton({
  open,
  disabled = false,
  disabledReason,
  onToggleAgentPanel,
}: {
  readonly open: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly onToggleAgentPanel: () => void;
}) {
  const { copy } = useZhiyuCopy();
  const unavailableLabel = disabledReason ?? copy.addCenter;
  return (
    <button
      type="button"
      aria-label={disabled ? unavailableLabel : copy.center}
      aria-pressed={open}
      title={disabled ? unavailableLabel : open ? copy.closeCenter : copy.center}
      disabled={disabled}
      data-nimi-semantic-id="zhiyu-primary-action"
      data-zhiyu-composer-tool="agent"
      data-zhiyu-composer-agent-center-state={open ? 'open' : 'closed'}
      onClick={disabled ? undefined : onToggleAgentPanel}
    >
      <SlidersHorizontal size={16} aria-hidden="true" />
    </button>
  );
}

export function RuntimeChatFailureNotice({
  chat,
  onOpenSettings,
  onReopen,
}: {
  readonly chat: ZhiyuEvidence['chat'];
  readonly onOpenSettings?: () => void;
  readonly onReopen?: () => void;
}) {
  const { language } = useZhiyuCopy();
  const chatCopy = conversationCopy[language];
  const configurationError = agentConfigurationErrorMessage(chat.reasonCode, language);
  return (
    <section
      className="zhiyu-home__chat-failure-notice"
      data-zhiyu-agent-chat-failure="true"
      data-zhiyu-agent-chat-failure-reason={chat.reasonCode}
      data-zhiyu-agent-chat-failure-action={chat.actionHint}
      aria-live="polite"
      aria-label={chatCopy.replyFailed}
    >
      <div className="zhiyu-home__chat-failure-mark" aria-hidden="true">
        <AlertTriangle size={17} />
      </div>
      <div className="zhiyu-home__chat-failure-copy">
        <span>{chatCopy.failed}</span>
        <strong>{chatCopy.notFinished}</strong>
        <p>{configurationError || chatCopy.reopenHint}</p>
        {configurationError && onOpenSettings ? <button type="button" onClick={onOpenSettings}>{chatCopy.checkModel}</button> : null}
        {onReopen ? <button type="button" onClick={onReopen}>{chatCopy.reopen}</button> : null}
        <details><summary>{chatCopy.details}</summary><p>{chat.reasonCode}</p><p>{chat.message}</p></details>
      </div>
    </section>
  );
}
