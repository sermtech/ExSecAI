import { lazy, Suspense } from 'react';
import { createBrowserRouter, RouterProvider, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from './contexts/ToastContext';
import { ChatTriggerProvider } from './contexts/ChatTriggerContext';
import { StreamHubProvider } from './contexts/StreamHubProvider';
import { ConfirmProvider } from './contexts/ConfirmContext';
import Toast from './components/Toast';
import Layout from './components/Layout';
import { ErrorBoundary } from './components/ErrorBoundary';

const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const BenchPage = lazy(() => import('./pages/BenchPage'));
const FlowsPage = lazy(() => import('./pages/FlowsPage'));
const SharePage = lazy(() => import('./pages/SharePage'));
const TasksPage = lazy(() => import('./pages/TasksPage'));
const TaskDetailPage = lazy(() => import('./pages/TaskDetailPage'));
const NewTaskPage = lazy(() => import('./pages/NewTaskPage'));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'));
const MemoryPage = lazy(() => import('./pages/MemoryPage'));
const SchedulePage = lazy(() => import('./pages/SchedulePage'));
const FilesPage = lazy(() => import('./pages/FilesPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const MorePage = lazy(() => import('./pages/MorePage'));
const ProjectsPage = lazy(() => import('./pages/ProjectsPage'));
const AgentsPage = lazy(() => import('./pages/AgentsPage'));
const ExpertPage = lazy(() => import('./pages/ExpertPage'));
const SkillsPage = lazy(() => import('./pages/SkillsPage'));
const RalphLoopsPage = lazy(() => import('./pages/RalphLoopsPage'));
const LiveAssistPage = lazy(() => import('./pages/LiveAssistPage'));
const VoiceDiagnosticsPage = lazy(() => import('./pages/VoiceDiagnosticsPage'));
const WorkflowsPage = lazy(() => import('./pages/WorkflowsPage'));
const CouncilsPage = lazy(() => import('./pages/CouncilsPage'));
const AutomationsPage = lazy(() => import('./pages/AutomationsPage'));
const PromptLibraryPage = lazy(() => import('./pages/PromptLibraryPage'));
const YouTubePage = lazy(() => import('./pages/YouTubePage'));
const CapturesPage = lazy(() => import('./pages/CapturesPage'));
const WorkspacesPage = lazy(() => import('./pages/WorkspacesPage'));
const IdePage = lazy(() => import('./pages/IdePage'));
const WorkspaceMissionPage = lazy(() => import('./pages/WorkspaceMissionPage'));
// Vision-board SPIKES, not shipped surfaces: deliberately absent from the nav and
// reachable only by typing the URL. Both persist to localStorage, never the server.
// Delete these two lines and the two routes below when one of them is chosen.
const BoardFlowSpike = lazy(() => import('./pages/spike/BoardFlowSpike'));
const BoardDrawSpike = lazy(() => import('./pages/spike/BoardDrawSpike'));
// Design gallery: a specimen of every ui/ primitive, URL-only like the spikes above.
const DesignGalleryPage = lazy(() => import('./pages/DesignGalleryPage'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 2000,
    },
  },
});

function page(Component: React.LazyExoticComponent<React.ComponentType>) {
  return (
    <ErrorBoundary>
      <Suspense fallback={null}>
        <Component />
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * Every route of the app, as descendant <Routes> under ONE splat route of a
 * data router (below). Exported so a test can mount the same tree under a
 * memory data router.
 */
export function AppRoutes() {
  return (
    <Routes>
      {/* Full-viewport standalone views (no app shell) */}
      {/* The sharer's view. Deliberately outside <Layout>: someone handed
          a link to get help should not land in someone else's dashboard. */}
      <Route path="/share" element={page(SharePage)} />
      <Route element={<Layout />}>
        <Route path="/" element={page(DashboardPage)} />
        <Route path="/bench" element={page(BenchPage)} />
        <Route path="/projects" element={page(ProjectsPage)} />
        <Route path="/tasks" element={page(TasksPage)} />
        <Route path="/tasks/new" element={page(NewTaskPage)} />
        <Route path="/tasks/:name" element={page(TaskDetailPage)} />
        <Route path="/tasks/by-name/*" element={page(TaskDetailPage)} />
        <Route path="/analytics" element={page(AnalyticsPage)} />
        <Route path="/skills" element={page(SkillsPage)} />
        <Route path="/memory" element={page(MemoryPage)} />
        <Route path="/schedule" element={page(SchedulePage)} />
        <Route path="/agents" element={page(AgentsPage)} />
        <Route path="/agents/:name" element={page(ExpertPage)} />
        <Route path="/recurring" element={<Navigate to="/schedule" replace />} />
        <Route path="/ralph-loops" element={page(RalphLoopsPage)} />
        <Route path="/ralph-loops/:id" element={page(RalphLoopsPage)} />
        <Route path="/workflows" element={page(WorkflowsPage)} />
        <Route path="/workflows/:id" element={page(WorkflowsPage)} />
        <Route path="/councils" element={page(CouncilsPage)} />
        <Route path="/councils/:id" element={page(CouncilsPage)} />
        {/* One parameter carrying `automation:<name>` or `workflow:<folder>`:
            the two are one thing to this page, and the prefix is the only
            bit that differs. */}
        <Route path="/automations" element={page(AutomationsPage)} />
        <Route path="/automations/:name" element={page(AutomationsPage)} />
        <Route path="/flows" element={page(FlowsPage)} />
        <Route path="/workspaces" element={page(WorkspacesPage)} />
        <Route path="/workspaces/:id" element={page(WorkspaceMissionPage)} />
        <Route path="/ide" element={page(IdePage)} />
        <Route path="/ide/:id" element={page(IdePage)} />
        <Route path="/live-assist" element={page(LiveAssistPage)} />
        <Route path="/voice-diagnostics" element={page(VoiceDiagnosticsPage)} />
        <Route path="/files" element={page(FilesPage)} />
        <Route path="/prompts" element={page(PromptLibraryPage)} />
        <Route path="/youtube" element={page(YouTubePage)} />
        <Route path="/captures" element={page(CapturesPage)} />
        <Route path="/settings" element={page(SettingsPage)} />
        <Route path="/more" element={page(MorePage)} />
        <Route path="/spike/board-flow" element={page(BoardFlowSpike)} />
        <Route path="/spike/board-draw" element={page(BoardDrawSpike)} />
        <Route path="/design" element={page(DesignGalleryPage)} />
      </Route>
    </Routes>
  );
}

/*
 * A DATA router (calm fixes, 2026-10-27), not <BrowserRouter>: react-router v7's
 * `useBlocker` -- the Settings leave guard (SET-01) -- throws "must be used
 * within a data router" under a plain BrowserRouter, so /settings would crash.
 * The minimal migration: one splat route whose element is the unchanged
 * <Routes> tree. Module-level so it is created once, not per render.
 */
const router = createBrowserRouter([{ path: '*', element: <AppRoutes /> }]);

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <StreamHubProvider>
        <ChatTriggerProvider>
        {/* Outside the router on purpose: a confirmation must survive the
            navigation it is guarding, and /share needs it as much as the shell. */}
        <ConfirmProvider>
          <RouterProvider router={router} />
        </ConfirmProvider>
        </ChatTriggerProvider>
        </StreamHubProvider>
        <Toast />
      </ToastProvider>
    </QueryClientProvider>
  );
}
