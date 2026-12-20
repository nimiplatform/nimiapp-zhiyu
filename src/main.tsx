import { createDesktopNimiAppSession } from '@nimiplatform/app-shell/runtime';
import React from 'react';
import { DesktopZhiyuFrame } from './production/surface.js';
import { createRoot } from 'react-dom/client';
import {
  NimiRendererHostProvider,
  createNimiRendererHostBinding,
  createNimiRendererThemeController,
  type NimiRendererHostMethodMap,
} from '@nimiplatform/kit/shell/renderer/host';
import { getShellHostLocale, installNimiShellRuntimeBridge } from '@nimiplatform/kit/shell/renderer/bridge';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { NimiMotionProvider } from '@nimiplatform/kit/ui/motion';
import './styles.css';
import './renderer/styles.css';
import { resolveSystemScheme, useSystemScheme } from './production/system-scheme.js';
import { initializeZhiyuLocale, mountBodyNimiShell, ZhiyuLanguageProvider } from './production/app-shell-host.js';

installNimiShellRuntimeBridge();
const localization = initializeZhiyuLocale(await getShellHostLocale());
const appSession = createDesktopNimiAppSession();

const root = document.getElementById('root');
if (!root) {
  throw new Error('zhiyu root element is missing');
}
root.classList.add('nimi-ui-module--zhiyu');

const overlayRoot = document.createElement('div');
overlayRoot.id = 'zhiyu-production-overlays';
overlayRoot.classList.add('nimi-ui-module--zhiyu');
document.body.append(overlayRoot);

const unmountShell = mountBodyNimiShell(appSession, __NIMI_APP_SHELL_BOOTSTRAP__);

const themeController = createNimiRendererThemeController({
  scheme: resolveSystemScheme(),
  density: 'regular',
});

const rendererHost = createNimiRendererHostBinding<NimiRendererHostMethodMap>({
  opaqueScopePrefix: 'zhiyu-production',
  declaredMethods: [],
  capabilities: [],
  localization,
  targets: { renderer: root, overlay: overlayRoot },
  theme: themeController,
  operations: {
    invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }),
  },
  overlays: {
    target: overlayRoot,
    acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }),
  },
  surfaceLifecycle: { reportReadyCandidate: () => undefined },
});

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-app-chrome
function DesktopZhiyuRoot() {
  const scheme = useSystemScheme(themeController);
  return (
    <NimiRendererHostProvider binding={rendererHost}>
      <NimiThemeProvider scheme={scheme}>
        <NimiMotionProvider>
          <TooltipProvider>
            <div className="flex h-full min-h-0 flex-col bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]">
              <DesktopZhiyuFrame host={rendererHost.facade} session={appSession} />
            </div>
          </TooltipProvider>
        </NimiMotionProvider>
      </NimiThemeProvider>
    </NimiRendererHostProvider>
  );
}

const reactRoot = createRoot(root);
reactRoot.render(
  <React.StrictMode>
    <ZhiyuLanguageProvider><DesktopZhiyuRoot /></ZhiyuLanguageProvider>
  </React.StrictMode>,
);

void appSession.start();
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    unmountShell();
    appSession.dispose();
    reactRoot.unmount();
    overlayRoot.remove();
  });
}
