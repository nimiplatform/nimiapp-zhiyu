import { useZhiyuCopy } from '../../production/locale.js';
import { Compass } from 'lucide-react';
import zhiyuLogoImage from '../assets/logo.png';
import { ZhiyuPartnerAvatarCard } from './ZhiyuPartnerAvatarCard';
import type { NimiLocalAppAgentHandle, NimiLocalAppAgentIntroductionClient } from '@nimiplatform/sdk/app';

type DesktopPresenceRailProps = {
  readonly onDiscover?: () => void;
  readonly discovering?: boolean;
  readonly agents: readonly {
    readonly itemKey: string;
    readonly agentHandle: NimiLocalAppAgentHandle | null;
    readonly displayName?: string | null;
    readonly avatarUrl: string | null;
  }[];
  readonly currentAgentHandle: string | null;
  readonly currentPartnerName: string;
  readonly hasCurrentPartner: boolean;
  readonly readIntroduction: NimiLocalAppAgentIntroductionClient['getIntroduction'];
  readonly onOpenPartner: (agentHandle: NimiLocalAppAgentHandle, section: 'overview' | 'cognition') => void;
  readonly onOpenCurrentAgent: () => void;
  readonly onSelectAgent: (agentHandle: NimiLocalAppAgentHandle) => void;
};

export function DesktopPresenceRail({
  agents, onDiscover, discovering,
  currentAgentHandle,
  currentPartnerName,
  hasCurrentPartner,
  onOpenCurrentAgent,
  onSelectAgent, readIntroduction, onOpenPartner,
}: DesktopPresenceRailProps) {
  const { copy } = useZhiyuCopy();
  return (
    <section
      className="zhiyu-agent-rail"
      data-zhiyu-region="presence"
    >
      <div className="zhiyu-agent-rail__logo" data-zhiyu-desktop-logo-image="zhiyu">
        <img src={zhiyuLogoImage} alt={copy.title} />
      </div>
      <button type="button" className="zhiyu-agent-rail__discover" aria-label={copy.discover} title={copy.discover} aria-pressed={Boolean(discovering)} onClick={onDiscover}><Compass size={21} aria-hidden="true" /></button>
      <div
        className="zhiyu-agent-rail__agents"
        data-zhiyu-region="relationship-rail"
        data-zhiyu-relationship-rail-density="desktop"
        data-zhiyu-relationship-rail-source="desktop-chat-relationship-rail"
        data-zhiyu-relationship-rail-empty={String(agents.length === 0)}
      >
        {agents.length > 0 ? <div className="zhiyu-agent-rail__separator" aria-hidden="true" /> : null}
        {agents.map((agent) => {
          const displayName = normalizedDisplayName(agent.displayName) ?? currentPartnerName;
          const isSelectedPartner = hasCurrentPartner && agent.agentHandle === currentAgentHandle;
          const isCurrent = !discovering && isSelectedPartner;
          const canSelect = Boolean(agent.agentHandle) && !isCurrent;
          return (
            <div
              key={agent.agentHandle ?? agent.itemKey}
              className="zhiyu-agent-rail__agent-row"
              data-zhiyu-local-agent-row="true"
            >
              <span
                className={`zhiyu-agent-rail__agent-indicator${isCurrent ? ' is-active' : ''}`}
                aria-hidden="true"
              />
              <ZhiyuPartnerAvatarCard agentHandle={agent.agentHandle} name={displayName} avatarUrl={agent.avatarUrl}
                placement="rail" readIntroduction={readIntroduction}
                onOpen={section => { if (agent.agentHandle) onOpenPartner(agent.agentHandle, section); }}
                onSelect={() => { if (canSelect && agent.agentHandle) onSelectAgent(agent.agentHandle); else if (isCurrent) onOpenCurrentAgent(); }}>
              <button
                type="button"
                className={`zhiyu-agent-rail__agent${isCurrent ? ' is-active' : ''}`}
                aria-label={isCurrent ? copy.current(displayName) : copy.choose(displayName)}
                data-zhiyu-local-agent-candidate="true"
                data-zhiyu-local-agent-candidate-active={String(isCurrent)}
                data-zhiyu-agent-handle={agent.agentHandle ?? ''}
                disabled={!agent.agentHandle}

              >
                {agent.avatarUrl ? (
                  <img
                    src={agent.avatarUrl}
                    alt=""
                    aria-hidden="true"
                    referrerPolicy="no-referrer"
                  />
                ) : partnerInitial(displayName)}
              </button>
              </ZhiyuPartnerAvatarCard>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function normalizedDisplayName(value: string | null | undefined): string | null {
  const displayName = value?.trim();
  return displayName || null;
}

function partnerInitial(value: string | null | undefined): string {
  const displayName = normalizedDisplayName(value);
  if (!displayName) {
    return '?';
  }
  const firstLetter = displayName.match(/[A-Za-z]/)?.[0];
  if (firstLetter) {
    return firstLetter.toUpperCase();
  }
  return Array.from(displayName)[0] || '?';
}
