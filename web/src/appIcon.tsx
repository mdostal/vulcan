// vs-21: which icon the app wears, the maker (default) or the furnace.
//
// The choice is the owner's `app.icon` (GET/PATCH /settings/app). The shell
// reads it once on start; the settings screen sets it after a save. A change
// shows at once, with no reload: the bar's tile, the browser tab's favicon
// and, in the desktop app, the running window's icon (Rust `set_app_icon`).
// The installed app's own icon is the bundle's and stays the maker.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { getAppSettings, type AppIconName } from './api';
import makerTile from './assets/icons/maker/app-icon.svg';
import makerLight from './assets/icons/maker/logo-color.svg';
import makerDark from './assets/icons/maker/logo-color-dark.svg';
import furnaceTile from './assets/icons/furnace/app-icon.svg';
import furnaceLight from './assets/icons/furnace/logo-color.svg';
import furnaceDark from './assets/icons/furnace/logo-color-dark.svg';

export interface AppIconFiles {
  name: AppIconName;
  label: string;
  /** The tile: the only form that goes on the steel bar (brand USAGE). */
  tile: string;
  /** The colour logo for a light page and for a dark page. */
  light: string;
  dark: string;
  /** The tab icon; it follows light and dark itself. */
  favicon: string;
}

const PUBLIC = import.meta.env.BASE_URL ?? '/';

export const APP_ICON_FILES: Record<AppIconName, AppIconFiles> = {
  maker: { name: 'maker', label: 'The maker', tile: makerTile, light: makerLight, dark: makerDark, favicon: `${PUBLIC}icons/maker/favicon.svg` },
  furnace: { name: 'furnace', label: 'The furnace', tile: furnaceTile, light: furnaceLight, dark: furnaceDark, favicon: `${PUBLIC}icons/furnace/favicon.svg` }
};

interface AppIconValue {
  icon: AppIconName;
  setIcon: (icon: AppIconName) => void;
}

const AppIconContext = createContext<AppIconValue>({ icon: 'maker', setIcon: () => {} });

export function useAppIcon(): AppIconValue {
  return useContext(AppIconContext);
}

/** Swap the tab icon. A new <link> is put in, since some browsers ignore a changed href. */
export function showFavicon(href: string): void {
  const old = document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
  if (old.length === 1 && old[0].getAttribute('href') === href) return;
  const link = document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/svg+xml';
  link.href = href;
  old.forEach((l) => l.remove());
  document.head.appendChild(link);
}

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/** In the desktop app, change the running window's icon. Elsewhere, nothing. */
export function showWindowIcon(icon: AppIconName): void {
  const tauri = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (typeof tauri?.invoke !== 'function') return;
  tauri.invoke('set_app_icon', { icon }).catch(() => {
    /* A platform that can't change it keeps the maker; the screen says so. */
  });
}

export function AppIconProvider({ children }: { children: ReactNode }) {
  const [icon, setIcon] = useState<AppIconName>('maker');
  // Set once the screen has chosen, so a slow first read can't undo a save.
  const chosen = useRef(false);

  useEffect(() => {
    let live = true;
    getAppSettings()
      .then((s) => {
        if (live && !chosen.current) setIcon(s.icon);
      })
      .catch(() => {
        /* No server or no file: the maker. */
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    showFavicon(APP_ICON_FILES[icon].favicon);
    showWindowIcon(icon);
  }, [icon]);

  const value: AppIconValue = {
    icon,
    setIcon: (next) => {
      chosen.current = true;
      setIcon(next);
    }
  };
  return <AppIconContext.Provider value={value}>{children}</AppIconContext.Provider>;
}
