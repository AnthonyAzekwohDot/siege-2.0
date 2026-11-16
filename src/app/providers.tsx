"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { VoiceCoachProvider } from "@/components/voice/voice-coach";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 5 * 60 * 1000,
            gcTime: 30 * 60 * 1000,
            retry: 1,
            networkMode: "offlineFirst",
            refetchOnWindowFocus: false,
          },
          mutations: {
            // Pause writes while offline instead of failing them, so the
            // optimistic UI is never rolled back on flaky signal. react-query
            // resumes paused mutations automatically on reconnect while the app
            // stays open. (A full durable cross-reload write queue —
            // persist + resumePausedMutations + mutationKey defaults — is a
            // deliberate next step; we do NOT persist optimistic writes here,
            // so the UI never claims a save that did not happen.)
            networkMode: "offlineFirst",
            // No automatic retries for writes (16 Nov 2026): a save that reached the server but lost its
            // answer would run twice, adding a meal again or flipping a walk back. A write made offline
            // still waits and goes once on reconnect; one that fails mid-flight shows its error instead.
            retry: 0,
          },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>
      <VoiceCoachProvider>{children}</VoiceCoachProvider>
    </QueryClientProvider>
  );
}
