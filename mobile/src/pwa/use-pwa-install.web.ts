import { useCallback, useEffect, useState } from 'react';
import type { PwaInstallState } from './use-pwa-install';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function manualInstallMessage(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/firefox/i.test(ua)) {
    return 'En Firefox, abre el menú del navegador y selecciona «Instalar» o «Añadir a la pantalla de inicio».';
  }
  if (/safari/i.test(ua) && !/chrome|chromium|crios|fxios/i.test(ua)) {
    return 'En Safari, toca el botón Compartir y selecciona «Añadir a pantalla de inicio».';
  }
  return 'Abre el menú de tu navegador y selecciona «Instalar aplicación» o «Añadir a la pantalla de inicio».';
}

export function usePwaInstall(): PwaInstallState {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(isStandalone);

  useEffect(() => {
    if (typeof window === 'undefined' || installed) return;

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setDeferredPrompt(null);
      setInstalled(true);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, [installed]);

  const install = useCallback(async (): Promise<string | null> => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
      }
      return null;
    }
    return manualInstallMessage();
  }, [deferredPrompt]);

  return {
    visible: !installed,
    install,
  };
}
