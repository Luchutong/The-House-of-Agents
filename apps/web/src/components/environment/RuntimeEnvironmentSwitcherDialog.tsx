import type { DesktopLaunchEnvironmentState } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { Dialog, DialogPanel, DialogPopup } from "../ui/dialog";
import { RuntimeEnvironmentPicker } from "./RuntimeEnvironmentPicker";

type SwitcherListener = (open: boolean) => void;
const listeners = new Set<SwitcherListener>();

export function openRuntimeEnvironmentSwitcher(): void {
  for (const listener of listeners) {
    listener(true);
  }
}

export function RuntimeEnvironmentSwitcherHost() {
  const [open, setOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to imperative dialog open events from sidebar/settings
  useEffect(() => {
    const listener: SwitcherListener = (nextOpen) => setOpen(nextOpen);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const handleSwitched = (_state: DesktopLaunchEnvironmentState) => {
    window.dispatchEvent(new CustomEvent("hoa:launch-environment-changed"));
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPopup className="max-w-lg" showCloseButton>
        <DialogPanel>
          <RuntimeEnvironmentPicker
            variant="dialog"
            onCancel={() => setOpen(false)}
            onSwitched={handleSwitched}
          />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
