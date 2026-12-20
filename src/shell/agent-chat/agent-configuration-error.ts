import type { NimiShellLocale } from '@nimiplatform/app-shell';

export function agentConfigurationErrorMessage(reasonCode: string | undefined, language: NimiShellLocale = 'zh'): string | null {
  const en = language === 'en';
  switch (reasonCode?.trim().toUpperCase().replaceAll('-', '_')) {
    case 'AI_CONFIG_NOT_FOUND':
      if (en) return 'Choose a text generation model under Models in the companion center.';
      return '伙伴还没有模型配置，请在「伙伴中心」的「模型」中设置文本生成。';
    case 'AI_CONFIG_INVALID':
      if (en) return 'Check the companion model. If it needs a longer context, choose a larger model or increase the context length in AI capabilities in Nimi Home.';
      return '当前模型配置无法完成这次回复。请检查伙伴模型。若上下文不足，可选用容量更大的模型，或在 Nimi Home 的「AI 能力」中调整本机模型的上下文长度。';
    case 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED':
      if (en) return 'Set up a model for this task in AI capabilities in Nimi Home.';
      return '这项任务还没有就绪的模型，请先到 Nimi 的「AI 能力」完成设置。';
    case 'AI_TEXT_BEHAVIOR_UNSUPPORTED':
      if (en) return 'Choose a model that supports this task in AI capabilities in Nimi Home.';
      return '当前模型不支持这次任务需要的行为，请在 Nimi 的「AI 能力」选择支持该任务的配置。';
    default:
      return null;
  }
}
