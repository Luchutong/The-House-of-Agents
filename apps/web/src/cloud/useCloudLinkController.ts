import type { EnvironmentId } from "@t3tools/contracts";

export function useCloudLinkController(_environmentId: EnvironmentId | null) {
  return {
    isSignedIn: false,
    isLoaded: true,
    userId: null as string | null,
    linkState: { data: null, isPending: false, error: null, refresh: () => {} },
    actionPending: false,
    connect: async () => {},
    disconnect: async () => {},
    refresh: () => {},
  };
}
