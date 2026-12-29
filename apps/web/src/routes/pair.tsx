import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { APP_DISPLAY_NAME } from "../branding";
import { submitServerAuthCredential } from "../environments/primary/auth";
import { Button } from "../components/ui/button";

export const Route = createFileRoute("/pair")({
  beforeLoad: async ({ context }) => {
    if (context.authGateState.status === "authenticated") {
      throw redirect({ to: "/", replace: true });
    }
    return { authGateState: context.authGateState };
  },
  component: LocalPairRouteView,
});

function LocalPairRouteView() {
  const router = useRouter();
  const { authGateState } = Route.useRouteContext();
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(
    authGateState.status === "requires-auth" ? (authGateState.errorMessage ?? null) : null,
  );

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await submitServerAuthCredential(token);
      router.history.replace("/");
      router.history.flush();
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid pairing token.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-dvh w-full items-center justify-center bg-background p-6">
      <form
        onSubmit={onSubmit}
        className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border bg-card p-6 shadow-sm"
      >
        <div className="space-y-1">
          <h1 className="text-base font-semibold text-foreground">{APP_DISPLAY_NAME}</h1>
          <p className="text-xs text-muted-foreground">
            Enter the one-time local token printed by the server to connect this browser.
          </p>
        </div>
        <input
          type="text"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          placeholder="One-time pairing token"
          autoFocus
          className="h-9 rounded-md border border-input bg-background px-3 font-mono text-sm text-foreground outline-none focus:ring-2 focus:ring-ring"
        />
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        <Button type="submit" disabled={submitting || token.trim().length === 0}>
          {submitting ? "Connecting..." : "Connect"}
        </Button>
      </form>
    </main>
  );
}
