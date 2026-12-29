import { createFileRoute, redirect } from "@tanstack/react-router";

import { RuntimeEnvironmentPicker } from "../components/environment/RuntimeEnvironmentPicker";
import { isElectron } from "../env";

export const Route = createFileRoute("/launch-picker")({
  beforeLoad: () => {
    if (!isElectron) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: LaunchPickerRouteView,
});

function LaunchPickerRouteView() {
  return (
    <main className="flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground">
      <div className="h-10 shrink-0 drag-region" />
      <RuntimeEnvironmentPicker variant="startup" />
    </main>
  );
}
