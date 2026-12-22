import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@nimiplatform/kit/ui';
import type { NimiAppSession, NimiAppSessionSnapshot, NimiAppView } from '@nimiplatform/app-shell';
import type { NimiRendererHostFacadeV1, NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { ZhiyuFrame } from './surface.js';
import { ZhiyuNavigationOwner, useZhiyuNavigationOwner } from '../shell/app/navigation.js';
import { clearZhiyuCharacterHandoffHash, readZhiyuCharacterHandoff } from '../web/character-handoff.js';
import { useNimiAppSessionSnapshot } from './app-shell-host.js';
import { useZhiyuCopy } from './locale.js';

type Host = NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;

export function selectZhiyuWebView(previous: NimiAppView | null, snapshot?: NimiAppSessionSnapshot) {
  if (!snapshot || snapshot.revoked || !snapshot.view || snapshot.view.scope?.signal.aborted) return null;
  const { view } = snapshot;
  return view.scope || previous?.viewKey === view.viewKey ? view : null;
}

export function ZhiyuWebFrame({
  view,
  host,
  renderSurface,
}: {
  view: NimiAppView;
  host: Host;
  renderSurface?: ReactNode;
}) {
  const { copy } = useZhiyuCopy();
  const [handoff, setHandoff] = useState(() => readZhiyuCharacterHandoff(window.location.hash));
  const { navigation } = useZhiyuNavigationOwner();
  useEffect(() => {
    if (handoff && 'ref' in handoff) {
      clearZhiyuCharacterHandoffHash();
      void navigation.replace({ id: 'discover', sourceRef: handoff.ref });
    }
  }, [handoff, navigation]);

  return (
    <ZhiyuFrame
      host={host}
      client={view.scope?.client ?? null}
      appName={copy.webTitle}
    >
      {handoff && 'invalid' in handoff ? (
        <section role="alert" className="m-auto flex max-w-md flex-col items-start gap-3 p-6 text-sm">
          <p>{copy.badCharacterLink}</p>
          <Button
            size="sm"
            onClick={() => {
              clearZhiyuCharacterHandoffHash();
              setHandoff(null);
            }}
          >
            {copy.continueZhiyu}
          </Button>
        </section>
      ) : renderSurface}
    </ZhiyuFrame>
  );
}

export function ZhiyuRemoteShell({
  session,
  host,
  renderSurface,
}: {
  readonly session: NimiAppSession;
  readonly host: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;
  readonly renderSurface?: ReactNode;
}) {
  const snapshot = useNimiAppSessionSnapshot(session);
  const view = snapshot.revoked ? null : snapshot.view;
  const connectedScope = view?.scope;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]">
      {connectedScope && !connectedScope.signal.aborted ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <ZhiyuNavigationOwner key={view.viewKey} viewKey={view.viewKey} runtimeSignal={connectedScope.signal}>
            <ZhiyuFrame
              host={host}
              client={connectedScope.client}
            >
              {renderSurface}
            </ZhiyuFrame>
          </ZhiyuNavigationOwner>
        </div>
      ) : null}
    </div>
  );
}
