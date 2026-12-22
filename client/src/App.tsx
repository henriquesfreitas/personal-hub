import React, { Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FullPageSpinner, RouteGuard } from './components/RouteGuard';
import { AuthProvider } from './contexts/auth-context';
import { LanguageProvider } from './contexts/language-context';
import { ThemeProvider, useTheme } from './contexts/theme-context';
import { APP_ROUTES, LOGIN_PATH, LazyLoginPage } from './routes/manifest';

// QueryClient is created outside the component so it isn't re-created on re-renders
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 min — matches server-side Yahoo Finance cache TTL
      retry: 1,
    },
  },
});

function ThemedToaster(): React.JSX.Element {
  const { resolvedTheme } = useTheme();
  return <Toaster position="bottom-right" richColors closeButton theme={resolvedTheme} />;
}

export default function App(): React.JSX.Element {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <LanguageProvider>
          <QueryClientProvider client={queryClient}>
            <AuthProvider queryClient={queryClient}>
              <BrowserRouter>
                <RouteGuard>
                  <Suspense fallback={<FullPageSpinner />}>
                    <Routes>
                      <Route path={LOGIN_PATH} element={<LazyLoginPage />} />
                      {APP_ROUTES.map((route) => {
                        const PageComponent = route.component;
                        return (
                          <Route key={route.id} path={route.path} element={<PageComponent />} />
                        );
                      })}
                      <Route path="*" element={<Navigate to="/" replace />} />
                    </Routes>
                  </Suspense>
                </RouteGuard>
              </BrowserRouter>
              <ThemedToaster />
            </AuthProvider>
          </QueryClientProvider>
        </LanguageProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
