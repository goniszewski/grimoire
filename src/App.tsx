import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { lazy, Suspense } from "react";
import Index from "./pages/Index";
import { demoRouterBasename, isDemoMode } from "@/demo/enabled";
import { DemoModeBanner } from "@/components/DemoModeBanner";
import { AppLockProvider } from "@/hooks/use-app-lock";
import { RouteChunkBoundary } from "@/components/RouteChunkBoundary";

// Index is the core route and stays in the initial bundle; every other route is
// split into its own chunk and fetched on first navigation.
const Domains = lazy(() => import("./pages/Domains"));
const Timeline = lazy(() => import("./pages/Timeline"));
const ReviewQueue = lazy(() => import("./pages/ReviewQueue"));
const Archive = lazy(() => import("./pages/Archive"));
const Trash = lazy(() => import("./pages/Trash"));
const Settings = lazy(() => import("./pages/Settings"));
const CategoryDetail = lazy(() => import("./pages/CategoryDetail"));
const Tags = lazy(() => import("./pages/Tags"));
const TagDetail = lazy(() => import("./pages/TagDetail"));
const NotFound = lazy(() => import("./pages/NotFound"));
const Revisit = lazy(() => import("./pages/Revisit"));
const Share = lazy(() => import("./pages/Share"));

const RouteFallback = () => (
  <div role="status" aria-live="polite" className="p-6 text-sm text-muted-foreground">
    Loading…
  </div>
);

const queryClient = new QueryClient();

const App = () => (
  <ThemeProvider attribute="class" defaultTheme="system" enableSystem storageKey="grimoire-theme">
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter basename={demoRouterBasename}>
          {isDemoMode && <DemoModeBanner />}
          <ErrorBoundary>
            <AppLockProvider>
              <RouteChunkBoundary>
                <Suspense fallback={<RouteFallback />}>
                  <Routes>
                    <Route path="/" element={<Index />} />
                    <Route path="/add" element={<Index />} />
                    <Route path="/domains" element={<Domains />} />
                    <Route path="/timeline" element={<Timeline />} />
                    <Route path="/review-queue" element={<ReviewQueue />} />
                    <Route path="/later" element={<Revisit />} />
                    <Route path="/archive" element={<Archive />} />
                    <Route path="/trash" element={<Trash />} />
                    <Route path="/settings" element={<Settings />} />
                    <Route path="/categories/:id" element={<CategoryDetail />} />
                    <Route path="/tags" element={<Tags />} />
                    <Route path="/tags/:tag" element={<TagDetail />} />
                    <Route path="/share" element={<Share />} />
                    {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
                    <Route path="*" element={<NotFound />} />
                  </Routes>
                </Suspense>
              </RouteChunkBoundary>
            </AppLockProvider>
          </ErrorBoundary>
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  </ThemeProvider>
);

export default App;
