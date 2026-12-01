export type PwaInstallState = {
  /** Whether the install button should be shown (web only, when not already installed). */
  visible: boolean;
  /** Triggers the native Chrome install prompt, or returns a manual instruction message for Firefox/Safari. */
  install: () => Promise<string | null>;
};

/** Native stub: the app is already installed on the device. */
export function usePwaInstall(): PwaInstallState {
  return {
    visible: false,
    install: async () => null,
  };
}
