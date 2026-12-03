import {
  Outlet,
  RouterProvider,
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
} from "@tanstack/react-router";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Sidebar } from "./components/Sidebar.tsx";
import { Toaster } from "./components/Toaster.tsx";
import { bridge } from "./lib/rpc.ts";
import { ChatPage } from "./routes/Chat.tsx";
import { GraphPage } from "./routes/Graph.tsx";
import { HomePage } from "./routes/Home.tsx";
import { SettingsPage } from "./routes/Settings.tsx";
import "./styles.css";

function Shell() {
  const navigate = useNavigate();
  useEffect(() => bridge?.onNavigate?.((to) => void navigate({ to })), [navigate]);

  if (!bridge) {
    return (
      <div className="grid h-full place-items-center bg-canvas p-8 text-center text-ink-2">
        <div>
          <p className="text-lg font-semibold text-ink">Lati runs as a desktop app.</p>
          <p className="mt-1">Start it with <code className="font-mono">pnpm dev</code> from the repo root.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="relative flex min-w-0 flex-1 flex-col border-l border-line bg-canvas">
        <Outlet />
        <Toaster />
      </main>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Shell });
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomePage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/chat/$chatId", component: ChatPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/graph",
    component: GraphPage,
    validateSearch: (s: Record<string, unknown>): { goal?: string; topic?: string; claim?: string } => ({
      ...(typeof s.goal === "string" ? { goal: s.goal } : {}),
      ...(typeof s.topic === "string" ? { topic: s.topic } : {}),
      ...(typeof s.claim === "string" ? { claim: s.claim } : {}),
    }),
  }),
  createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsPage }),
]);

const router = createRouter({ routeTree, history: createHashHistory() });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
