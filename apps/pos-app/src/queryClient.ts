import { QueryClient } from '@tanstack/react-query';

/**
 * `networkMode: 'always'`: without it requests are held back while the browser says there is no network, and the till would wait
 * without a word instead of noticing it is offline.
 */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5000, retry: 1, networkMode: 'always' }, mutations: { networkMode: 'always' } },
});
