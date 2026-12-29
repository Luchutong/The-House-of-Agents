import type { ScopedProjectRef } from "@t3tools/contracts";
import type { EnvironmentId } from "@t3tools/contracts";

export function openAddProjectToMachine(_input: {
  readonly projectRef: ScopedProjectRef;
  readonly targetEnvironmentId?: EnvironmentId | null;
}): void {}

export function AddProjectToMachineDialogHost() {
  return null;
}
