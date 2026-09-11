// Root route wiring (d-02). Routing library: react-router-dom — the
// standard, well-supported choice for a client-side React router; nothing
// about this app's small route count argues for hand-rolling one instead,
// and using the standard library keeps later stories (d-04 workspace
// detail/edit, d-06 project map, etc. — see
// .pHive/epics/vulcan-brand-and-dashboard/) from having to invent route
// matching, params, and links themselves.
//
// Just one route today: WorkspaceList (d-02) at "/". Later screens add
// their own <Route> entries here.
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { WorkspaceList } from './screens/WorkspaceList';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<WorkspaceList />} />
      </Routes>
    </BrowserRouter>
  );
}
