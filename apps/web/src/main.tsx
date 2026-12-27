import { ConnectionGate } from "./components/Connection.tsx";
import {
  Outlet,
  RouterProvider,
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { MobileNavContext, useVisualViewport } from "./components/MobileNav.tsx";
import { createRoot } from "react-dom/client";
import { Sidebar } from "./components/Sidebar.tsx";
import { Toaster } from "./components/Toaster.tsx";
import { bridge, remote } from "./lib/rpc.ts";
import { usePhone } from "./lib/useNarrow.ts";
import { ChatPage } from "./routes/Chat.tsx";
import { GraphPage } from "./routes/Graph.tsx";
import { HomePage } from "./routes/Home.tsx";
import { LibraryPage } from "./routes/Library.tsx";
import { SettingsPage } from "./routes/Settings.tsx";
import "./styles.css";
import "./mobile.css";

function Shell() {
  const navigate = useNavigate();
  useEffect(() => bridge?.onNavigate?.((to) => void navigate({ to })), [navigate]);
  const phone = usePhone();
  const [drawer, setDrawer] = useState(false);
  const nav = useMemo(() => ({ phone, open: phone && drawer, setOpen: setDrawer }), [phone, drawer]);
  useVisualViewport(phone);
  // Going somewhere closes the drawer.
  const location = useRouterState({ select: (s) => s.location.href });
  useEffect(() => setDrawer(false), [location, phone]);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!nav.open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.querySelector<HTMLElement>("a, button")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[role=dialog], [role=menu]")) setDrawer(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [nav.open]);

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
    <MobileNavContext.Provider value={nav}>
      <div className="app-shell flex h-full" data-phone={phone || undefined} data-remote={remote || undefined}>
        {phone ? (
          <div className="mobile-drawer" data-open={nav.open || undefined} inert={!nav.open}>
            <div className="mobile-drawer-scrim" aria-hidden onClick={() => setDrawer(false)} />
            <div ref={panel} onClick={(event) => {
              if ((event.target as Element).closest("a")) setDrawer(false);
            }} role="dialog" aria-modal="true" aria-label="Navigation" className="mobile-drawer-panel">
              <Sidebar />
            </div>
          </div>
        ) : (
          <Sidebar />
        )}
        <main className="relative flex min-w-0 flex-1 flex-col border-l border-line bg-canvas max-md:border-l-0" inert={nav.open}>
          <Outlet />
          <Toaster />
        </main>
      </div>
    </MobileNavContext.Provider>
  );
}

const rootRoute = createRootRoute({ component: Shell });
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomePage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/new", component: () => <HomePage newGoal /> }),
  createRoute({ getParentRoute: () => rootRoute, path: "/library", component: LibraryPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/chat/$chatId", component: ChatPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/graph",
    component: GraphPage,
    validateSearch: (s: Record<string, unknown>): { goal?: string; topic?: string; claim?: string; fact?: string; set?: string } => ({
      ...(typeof s.goal === "string" ? { goal: s.goal } : {}),
      ...(typeof s.topic === "string" ? { topic: s.topic } : {}),
      ...(typeof s.claim === "string" ? { claim: s.claim } : {}),
      ...(typeof s.fact === "string" ? { fact: s.fact } : {}),
      ...(typeof s.set === "string" ? { set: s.set } : {}),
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
    <ConnectionGate><RouterProvider router={router} /></ConnectionGate>
  </StrictMode>,
);
