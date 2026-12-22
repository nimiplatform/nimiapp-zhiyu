import { getNimiShell, type NimiAppSession } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { NimiRendererHostFacadeV1, NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { NimiToaster } from '@nimiplatform/kit/ui';
import { NimiAppChrome } from '@nimiplatform/kit/ui/app-chrome';
import type { NimiAppCommand } from '@nimiplatform/kit/core/app-commands';
import { zhiyuCanonicalRendererFactory } from '../renderer/factory.js';
import { createZhiyuProductionBindings } from './renderer-bindings.js';
import { ZhiyuRuntimeClientContext, ZhiyuTransportConnectedContext } from './transport-context.js';
import { useDesktopHandoffDrafts, useZhiyuNavigationOwner, ZhiyuNavigationOwner } from '../shell/app/navigation.js';
import { useNimiAppSessionSnapshot } from './app-shell-host.js';
import { useZhiyuCopy } from './locale.js';
import appPackage from '../../package.json';

type CanonicalInstance = ReturnType<typeof zhiyuCanonicalRendererFactory.createInstance>;

function ZhiyuProductionSurface({
  host,
  client,
}: {
  host: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;
  client?: NimiAppRuntimeClient | null;
}) {
  const [canonical, setCanonical] = useState<CanonicalInstance | null>(null);
  const committedRef = useRef<CanonicalInstance | null>(null);
  committedRef.current = canonical;

  useEffect(() => {
    // Keep the live surface mounted across transient Web disconnects (`client === null`)
    // so styled messages, quotes, scroll position, and editable drafts stay intact.
    if (client === null) return;
    const instance = zhiyuCanonicalRendererFactory.createInstance(
      createZhiyuProductionBindings(host, { client }),
    );
    setCanonical(instance);
    return () => {
      if (committedRef.current !== instance) instance.dispose();
    };
  }, [host, client]);

  useEffect(() => {
    if (!canonical) return;
    return () => canonical.dispose();
  }, [canonical]);

  return (
    <ZhiyuRuntimeClientContext.Provider value={client ?? null}>
      <ZhiyuTransportConnectedContext.Provider value={client !== null}>
        {canonical?.surfaces.main.render() ?? null}
      </ZhiyuTransportConnectedContext.Provider>
    </ZhiyuRuntimeClientContext.Provider>
  );
}

function ZhiyuWindowChrome({ appName, commands, owner }: {
  appName?: string;
  commands?: readonly NimiAppCommand[];
  owner?: ReturnType<typeof useZhiyuNavigationOwner>;
}) {
  const { copy, language } = useZhiyuCopy();
  return (
    <NimiAppChrome
      metadata={{ name: appName ?? copy.title, version: appPackage.version }}
      locale={language}
      commands={commands}
      navigation={owner?.navigation}
      navigationEnabled={owner?.ready}
      sidebar={owner?.ready && owner.hasSidebar ? { visible: owner.sidebarVisible, onVisibleChange: owner.setSidebarVisible } : undefined}
    />
  );
}

export function DesktopZhiyuFrame({ host, session }: {
  host: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;
  session: NimiAppSession;
}) {
  const snapshot = useNimiAppSessionSnapshot(session);
  const handoffDrafts = useDesktopHandoffDrafts(snapshot);
  if (snapshot.revoked || snapshot.identity.status !== 'signed-in' || !snapshot.view?.scope || snapshot.view.scope.signal.aborted) {
    return <ZhiyuWindowChrome />;
  }
  const { scope, viewKey } = snapshot.view;
  const name = snapshot.identity.user?.displayName;
  const commands: readonly NimiAppCommand[] = session.account.kind === 'home-managed' ? [{
    id: 'zhiyu.account.manage', menu: 'file', group: 'account', order: 10,
    label: name ? `Nimi Center · ${name}` : 'Nimi Center',
    state: () => ({ visible: true, enabled: true }),
    execute: () => getNimiShell()?.openCenter({ section: 'account' }),
  }] : [];
  return (
    <div className="min-h-0 flex-1 overflow-hidden">
      <ZhiyuNavigationOwner key={viewKey} viewKey={viewKey} runtimeSignal={scope.signal} handoffDrafts={handoffDrafts}>
        <ZhiyuFrame host={host} client={scope.client} commands={commands} />
      </ZhiyuNavigationOwner>
    </div>
  );
}

export function ZhiyuFrame({
  host,
  client,
  commands,
  appName,
  children,
}: {
  client?: NimiAppRuntimeClient | null;
  host: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;
  commands?: readonly NimiAppCommand[];
  appName?: string;
  children?: ReactNode;
}) {
  const owner = useZhiyuNavigationOwner();
  const { copy } = useZhiyuCopy();
  useEffect(() => { owner.setReady(true); return () => owner.setReady(false); }, [owner.setReady]);
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]">
      <ZhiyuWindowChrome appName={appName} commands={commands} owner={owner} />
      <div className="min-h-0 flex-1 overflow-hidden">
        {children !== undefined ? (
          <ZhiyuRuntimeClientContext.Provider value={client ?? null}>
            <ZhiyuTransportConnectedContext.Provider value={client !== null}>
              {children}
            </ZhiyuTransportConnectedContext.Provider>
          </ZhiyuRuntimeClientContext.Provider>
        ) : (
          <ZhiyuProductionSurface host={host} client={client} />
        )}
      </div>
      <NimiToaster dismissLabel={copy.close} />
    </div>
  );
}
