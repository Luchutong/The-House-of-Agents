import type { ReactNode } from "react";

export function DesktopSignInStep({
  children,
}: {
  readonly enabled?: boolean;
  readonly children: ReactNode;
}) {
  return <>{children}</>;
}
