interface AndroidOrientationBridge {
  setOrientation: (mode: 'landscape' | 'portrait') => void;
}

interface IOSMessageHandler {
  postMessage: (message: 'landscape' | 'portrait') => void;
}

interface FullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: 'landscape' | 'portrait') => Promise<void>;
  unlock?: () => void;
};

declare global {
  interface Window {
    AndroidOrientation?: AndroidOrientationBridge;
    webkit?: {
      messageHandlers?: {
        gpsplusOrientation?: IOSMessageHandler;
      };
    };
  }
}

let enteredFullscreenForGame = false;
let lockAttemptInFlight = false;

export function isNativeOrientationBridgeAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.AndroidOrientation?.setOrientation ||
      window.webkit?.messageHandlers?.gpsplusOrientation?.postMessage
  );
}

export function isMobileOrTouchViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const coarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const mobileUA = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');
  return coarsePointer || mobileUA;
}

export function supportsPwaOrientationLock(): boolean {
  if (typeof window === 'undefined') return false;
  const orientation = window.screen?.orientation as LockableOrientation | undefined;
  return typeof orientation?.lock === 'function';
}

export function isInFullscreen(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as FullscreenDocument;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

function tryRequestFullscreen(): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (isInFullscreen()) return Promise.resolve(true);

  const el = document.documentElement as FullscreenElement;
  try {
    if (typeof el.requestFullscreen === 'function') {
      return el
        .requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions)
        .then(() => {
          enteredFullscreenForGame = true;
          return true;
        })
        .catch(() => false);
    }
    if (typeof el.webkitRequestFullscreen === 'function') {
      const result = el.webkitRequestFullscreen();
      if (result && typeof (result as Promise<void>).then === 'function') {
        return (result as Promise<void>)
          .then(() => {
            enteredFullscreenForGame = true;
            return true;
          })
          .catch(() => false);
      }
      enteredFullscreenForGame = true;
      return Promise.resolve(true);
    }
  } catch {
    return Promise.resolve(false);
  }
  return Promise.resolve(false);
}

function tryExitFullscreen(): void {
  if (typeof document === 'undefined') return;
  if (!enteredFullscreenForGame && !isInFullscreen()) return;
  enteredFullscreenForGame = false;

  const doc = document as FullscreenDocument;
  try {
    if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
      doc.exitFullscreen().catch(() => {});
    } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
      const result = doc.webkitExitFullscreen();
      if (result && typeof (result as Promise<void>).catch === 'function') {
        (result as Promise<void>).catch(() => {});
      }
    }
  } catch {
    // Ignore fullscreen exit errors
  }
}

export function lockGameLandscape(): void {
  try {
    if (window.AndroidOrientation?.setOrientation) {
      window.AndroidOrientation.setOrientation('landscape');
      return;
    }
    if (window.webkit?.messageHandlers?.gpsplusOrientation?.postMessage) {
      window.webkit.messageHandlers.gpsplusOrientation.postMessage('landscape');
      return;
    }

    const orientation = window.screen?.orientation as LockableOrientation | undefined;
    if (!orientation?.lock || lockAttemptInFlight) return;

    // Android Chrome / Chromium PWAs require fullscreen mode before allowing orientation.lock()
    lockAttemptInFlight = true;
    const lockNow = () => {
      orientation
        .lock?.('landscape')
        .catch(() => {
          // Unsupported browsers (e.g. iOS Safari/PWA) fall back to CSS-rotated landscape
        })
        .finally(() => {
          lockAttemptInFlight = false;
        });
    };

    if (isInFullscreen()) {
      lockNow();
      return;
    }

    tryRequestFullscreen()
      .then(() => {
        lockNow();
      })
      .catch(() => {
        lockAttemptInFlight = false;
      });
  } catch {
    lockAttemptInFlight = false;
  }
}

export function restoreAppPortrait(): void {
  try {
    if (window.AndroidOrientation?.setOrientation) {
      window.AndroidOrientation.setOrientation('portrait');
      return;
    }
    if (window.webkit?.messageHandlers?.gpsplusOrientation?.postMessage) {
      window.webkit.messageHandlers.gpsplusOrientation.postMessage('portrait');
      return;
    }

    lockAttemptInFlight = false;
    const orientation = window.screen?.orientation as LockableOrientation | undefined;
    if (orientation?.unlock) {
      orientation.unlock();
    }
    if (enteredFullscreenForGame) {
      tryExitFullscreen();
    }
  } catch {
    // Ignore unsupported orientation APIs gracefully
  }
}

export function mapPointerToCanvasLocal(
  clientX: number,
  clientY: number,
  canvas: HTMLCanvasElement,
  isRotated90CW: boolean
): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  if (!isRotated90CW) {
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }
  const localW = canvas.clientWidth || rect.height;
  const localH = canvas.clientHeight || rect.width;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;
  return {
    x: localW / 2 + dy,
    y: localH / 2 - dx,
  };
}
