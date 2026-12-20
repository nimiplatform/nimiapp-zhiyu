export type ZhiyuHandoffReceiver = {
  readonly appId: string;
  readonly displayName: string;
  readonly activitySourceRef: string;
};

export type ZhiyuHandoffSelection = {
  readonly senderScopeRef: string;
  readonly selected?: ZhiyuHandoffReceiver;
  readonly draft?: string;
};

export type ZhiyuHandoffSubmitPayload = {
  readonly agentHandle: string;
  readonly requestId: string;
  readonly text: string;
  readonly handoffBriefText: string;
  readonly confirmedHandoffReceiverRef: string;
};

export type ZhiyuHandoffSubmitResult = {
  readonly outcome: 'ACCEPTED' | 'AMBIGUOUS_CANDIDATES' | 'DEFERRED_BODY_OFFLINE' | 'UNSPECIFIED';
  readonly receiver?: Pick<ZhiyuHandoffReceiver, 'appId' | 'displayName'>;
  readonly resolvedWorkSessionRef: string;
  readonly workSessionStatus?: string;
  readonly sessionKind: string;
  readonly ownerBodyKind: string;
  readonly routeReason: string;
  readonly deduplicated: boolean;
};

export interface ZhiyuWorkHandoffBridge {
  getSelectedReceiver(conversationAnchorId: string): Promise<ZhiyuHandoffSelection | { error: 'accessDenied' }>;
  saveDraft(senderScopeRef: string, conversationAnchorId: string | null, draft: string | null): void;
  submit(payload: ZhiyuHandoffSubmitPayload): Promise<ZhiyuHandoffSubmitResult | { error: 'accessDenied' | 'receiverChanged' }>;
}
