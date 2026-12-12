import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { router } from './router.js';
import { ConfirmHost } from './ui/confirm.js';
import { ReauthHost } from './ui/reauth.js';
import { UpdateBanner } from './ui/UpdateBanner.js';
import { must } from '@wansurvey/schema';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
});

/** The staff application: the router and the query cache. */
export function startApp() {
  createRoot(must(document.getElementById('root'), 'the page to have a #root element')).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <ConfirmHost />
        <ReauthHost />
        <UpdateBanner />
      </QueryClientProvider>
    </StrictMode>,
  );
}
