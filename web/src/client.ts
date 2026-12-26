import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api";

export const createClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        // By default a request made offline waits, and the page says "Loading" until the connection is back. This one fails and says so.
        networkMode: "always",
        // That setting would also turn this off.
        refetchOnReconnect: true,
        // Retry only what can recover, such as the API still starting up.
        retry: (failures, error) => failures < 4 && error instanceof ApiError && (error.status === 0 || error.status >= 500),
        retryDelay: 800,
      },
      mutations: { networkMode: "always" },
    },
  });
