// Root route wiring (d-02). Routing library: react-router-dom — the
// standard, well-supported choice for a client-side React router; nothing
// about this app's small route count argues for hand-rolling one instead,
// and using the standard library keeps later stories (d-06 project map,
// etc. — see .pHive/epics/vulcan-brand-and-dashboard/) from having to
// invent route matching, params, and links themselves.
//
// Four routes: WorkspaceList (d-02) at "/", WorkspaceDetail (d-04) at
// "/workspaces/:id", ProjectMap (d-06) at "/workspaces/:id/map", and Config
// (d-05) at "/config" — a persistent nav bar above <Routes> links to the
// top-level screens (WorkspaceDetail and ProjectMap are reached via
// WorkspaceList's/WorkspaceDetail's own per-workspace links, not this nav).
// Later screens add their own <Route> entries (and nav links, if top-level)
// here.
import { BrowserRouter, Routes, Route, Link } from 'react-router-dom';
import { WorkspaceList } from './screens/WorkspaceList';
import { WorkspaceDetail } from './screens/WorkspaceDetail';
import { ProjectMap } from './screens/ProjectMap';
import { Config } from './screens/Config';

export function App() {
  return (
    <BrowserRouter>
      <nav>
        <Link to="/">Workspaces</Link>
        {' | '}
        <Link to="/config">Config</Link>
      </nav>
      <Routes>
        <Route path="/" element={<WorkspaceList />} />
        <Route path="/workspaces/:id" element={<WorkspaceDetail />} />
        <Route path="/workspaces/:id/map" element={<ProjectMap />} />
        <Route path="/config" element={<Config />} />
      </Routes>
    </BrowserRouter>
  );
}
