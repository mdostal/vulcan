// Root route wiring (d-02). Routing library: react-router-dom — the
// standard, well-supported choice for a client-side React router; nothing
// about this app's small route count argues for hand-rolling one instead,
// and using the standard library keeps later stories (d-06 project map,
// etc. — see .pHive/epics/vulcan-brand-and-dashboard/) from having to
// invent route matching, params, and links themselves.
//
// Two routes: WorkspaceList (d-02) at "/", and WorkspaceDetail (d-04) at
// "/workspaces/:id". Later screens add their own <Route> entries here.
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { WorkspaceList } from './screens/WorkspaceList';
import { WorkspaceDetail } from './screens/WorkspaceDetail';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<WorkspaceList />} />
        <Route path="/workspaces/:id" element={<WorkspaceDetail />} />
      </Routes>
    </BrowserRouter>
  );
}
