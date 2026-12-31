// Root route wiring (d-02), dressed by vs-19. Routing library:
// react-router-dom — the standard, well-supported choice for a client-side
// React router.
//
// Six routes: WorkspaceList (d-02) at "/", WorkspaceDetail (d-04) at
// "/workspaces/:id", ProjectMap (d-06) at "/workspaces/:id/map", Settings
// (vs-13) at "/settings", its first-run setup (vs-14) at "/settings/setup",
// the read-only repo differences (vs-15) at "/settings/differences" and
// Config (d-05) at "/config". The shell is the one from
// .pHive/design/app-look/: a skip link, the steel bar with the logo and the
// main menu, and <main id="main"> that each screen fills with its band and
// body. Workspaces stays the current menu item on a workspace and its map,
// as drawn. The menu is Workspaces | Settings | Repo config, as drawn.
// The bar's tile is the owner's app icon, the maker or the furnace (vs-21,
// appIcon.tsx).
import { BrowserRouter, Routes, Route, Link, useLocation } from 'react-router-dom';
import { WorkspaceList } from './screens/WorkspaceList';
import { WorkspaceDetail } from './screens/WorkspaceDetail';
import { ProjectMap } from './screens/ProjectMap';
import { Config } from './screens/Config';
import { Settings } from './screens/Settings';
import { APP_ICON_FILES, AppIconProvider, useAppIcon } from './appIcon';
import { SettingsSetup } from './screens/SettingsSetup';
import { SettingsDifferences } from './screens/SettingsDifferences';

function Shell() {
  const { pathname } = useLocation();
  const onConfig = pathname.startsWith('/config');
  const onSettings = pathname.startsWith('/settings');
  const onWorkspaces = !onConfig && !onSettings;
  const { icon } = useAppIcon();
  return (
    <>
      <a className="skip" href="#main">
        Skip to the content
      </a>
      <header className="bar">
        <div className="in">
          <Link className="brand" to="/">
            <img src={APP_ICON_FILES[icon].tile} width={32} height={32} alt="Vulcan" data-icon={icon} />
            <span aria-hidden="true">Vulcan</span>
          </Link>
          <nav aria-label="Main">
            <ul role="list">
              <li>
                <Link to="/" aria-current={onWorkspaces ? 'page' : undefined}>
                  Workspaces
                </Link>
              </li>
              <li>
                <Link to="/settings" aria-current={onSettings ? 'page' : undefined}>
                  Settings
                </Link>
              </li>
              <li>
                <Link to="/config" aria-current={onConfig ? 'page' : undefined}>
                  Repo config
                </Link>
              </li>
            </ul>
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<WorkspaceList />} />
          <Route path="/workspaces/:id" element={<WorkspaceDetail />} />
          <Route path="/workspaces/:id/map" element={<ProjectMap />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/settings/setup" element={<SettingsSetup />} />
          <Route path="/settings/differences" element={<SettingsDifferences />} />
          <Route path="/config" element={<Config />} />
        </Routes>
      </main>
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppIconProvider>
        <Shell />
      </AppIconProvider>
    </BrowserRouter>
  );
}
