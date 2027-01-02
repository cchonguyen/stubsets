import { after, afterEach, before } from 'node:test';
import { Window } from 'happy-dom';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLSelectElement',
  'HTMLButtonElement',
  'HTMLAnchorElement',
  'Element',
  'Node',
  'Text',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'KeyboardEvent',
  'FocusEvent',
  'PopStateEvent',
  'MutationObserver',
  'DocumentFragment',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'localStorage',
  'sessionStorage',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

let activeWindow: Window | null = null;
let savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
let savedFetch: typeof globalThis.fetch | undefined;

export function installDomEnv(): Window {
  if (activeWindow) return activeWindow;
  const win = new Window({ url: 'http://localhost:3000/' });
  savedDescriptors = new Map();
  for (const key of GLOBAL_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  savedFetch = globalThis.fetch;

  const setGlobal = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  };

  setGlobal('window', win);
  setGlobal('document', win.document);
  setGlobal('navigator', win.navigator);
  setGlobal('HTMLElement', win.HTMLElement);
  setGlobal('HTMLInputElement', win.HTMLInputElement);
  setGlobal('HTMLTextAreaElement', win.HTMLTextAreaElement);
  setGlobal('HTMLSelectElement', win.HTMLSelectElement);
  setGlobal('HTMLButtonElement', win.HTMLButtonElement);
  setGlobal('HTMLAnchorElement', win.HTMLAnchorElement);
  setGlobal('Element', win.Element);
  setGlobal('Node', win.Node);
  setGlobal('Text', win.Text);
  setGlobal('Event', win.Event);
  setGlobal('CustomEvent', win.CustomEvent);
  setGlobal('MouseEvent', win.MouseEvent);
  setGlobal('KeyboardEvent', win.KeyboardEvent);
  setGlobal('FocusEvent', win.FocusEvent);
  setGlobal('PopStateEvent', win.PopStateEvent);
  setGlobal('MutationObserver', win.MutationObserver);
  setGlobal('DocumentFragment', win.DocumentFragment);
  setGlobal('getComputedStyle', win.getComputedStyle.bind(win));
  setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0) as unknown as number);
  setGlobal('cancelAnimationFrame', (id: number) => win.clearTimeout(id as unknown as ReturnType<typeof setTimeout>));
  setGlobal('localStorage', win.localStorage);
  setGlobal('sessionStorage', win.sessionStorage);
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true);

  // Hard-block unmocked network calls inside UI tests.
  setGlobal('fetch', async (input: unknown) => {
    throw new Error(`Unmocked fetch blocked inside UI test: ${String(input)}`);
  });

  if (!win.matchMedia) {
    (win as unknown as { matchMedia: typeof globalThis.matchMedia }).matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }

  activeWindow = win;
  return win;
}

export function uninstallDomEnv(): void {
  if (!activeWindow) return;
  const win = activeWindow;
  activeWindow = null;
  for (const key of GLOBAL_KEYS) {
    const desc = savedDescriptors.get(key);
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  savedDescriptors.clear();
  if (savedFetch) {
    globalThis.fetch = savedFetch;
    savedFetch = undefined;
  }
  void win.happyDOM.abort();
}

export function setupDomSuite(cleanup?: () => void): void {
  installDomEnv();
  before(() => {
    installDomEnv();
  });
  afterEach(() => {
    cleanup?.();
    if (activeWindow) {
      activeWindow.document.body.innerHTML = '';
      activeWindow.localStorage.clear();
      activeWindow.sessionStorage.clear();
    }
  });
  after(() => {
    uninstallDomEnv();
  });
}

// Install immediately when imported so @testing-library/react's `screen` binds to happy-dom's document.
installDomEnv();
