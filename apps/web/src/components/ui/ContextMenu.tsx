import { Check } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn";
import { Kbd } from "./primitives";

export type ContextMenuEntry =
  | {
      type?: "item";
      id: string;
      label: string;
      description?: string;
      icon?: ComponentType<{ className?: string }>;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
      onSelect: () => void | Promise<void>;
    }
  | { type: "separator"; id: string }
  | { type: "label"; id: string; label: string };

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuEntry[];
}

type MenuItem = Extract<ContextMenuEntry, { onSelect: () => void | Promise<void> }>;
const viewportPadding = 8;

export function ContextMenuHost({ state, onClose }: { state: ContextMenuState | null; onClose: () => void }) {
  if (!state || typeof document === "undefined") return null;

  return createPortal(<OpenContextMenu state={state} onClose={onClose} />, document.body);
}

function OpenContextMenu({ state, onClose }: { state: ContextMenuState; onClose: () => void }) {
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const items = state.items.filter((entry): entry is MenuItem => "onSelect" in entry && !entry.disabled);
  const activeIndex = items.findIndex(item => item.id === activeId);
  const activeItem = items[activeIndex];

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const { width, height } = menu.getBoundingClientRect();
    const clamp = (position: number, size: number, viewportSize: number) =>
      Math.max(viewportPadding, Math.min(position, viewportSize - size - viewportPadding));

    menu.style.left = `${clamp(state.x, width, window.innerWidth)}px`;
    menu.style.top = `${clamp(state.y, height, window.innerHeight)}px`;
  }, [state]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const previous = document.activeElement;
    menu?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement === menu && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (activeItem) document.getElementById(`${menuId}-${activeItem.id}`)?.scrollIntoView({ block: "nearest" });
  }, [activeItem, menuId]);

  useEffect(() => {
    const dismissOutside = (event: Event) => {
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) onClose();
    };

    window.addEventListener("pointerdown", dismissOutside, true);
    window.addEventListener("contextmenu", dismissOutside, true);
    window.addEventListener("scroll", dismissOutside, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", dismissOutside, true);
      window.removeEventListener("contextmenu", dismissOutside, true);
      window.removeEventListener("scroll", dismissOutside, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  async function selectItem(item: MenuItem) {
    if (item.disabled) return;
    onClose();
    try {
      await item.onSelect();
    } catch (error) {
      console.error("Context menu action failed", error);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      onClose();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (items.length === 0) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const lastIndex = items.length - 1;
      let nextIndex = 0;
      if (event.key === "End") nextIndex = lastIndex;
      if (event.key === "ArrowDown") nextIndex = activeIndex === lastIndex ? 0 : activeIndex + 1;
      if (event.key === "ArrowUp") nextIndex = activeIndex <= 0 ? lastIndex : activeIndex - 1;
      setActiveId(items[nextIndex]?.id ?? null);
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const target = activeItem ?? items[0];
      if (target) void selectItem(target);
    }
  }

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="操作菜单"
      aria-activedescendant={activeItem ? `${menuId}-${activeItem.id}` : undefined}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onContextMenu={event => event.preventDefault()}
      className="dropdown-glass fixed z-[100] max-h-[calc(100dvh-16px)] w-max min-w-[min(11rem,calc(100vw-16px))] max-w-[min(22rem,calc(100vw-16px))] overflow-y-auto overscroll-contain rounded-xl p-1 text-[var(--foreground)] outline-none"
    >
      {state.items.map(entry => {
        if (entry.type === "separator") {
          return <div key={entry.id} role="separator" className="mx-1.5 my-1 border-t border-[var(--border)]" />;
        }
        if (entry.type === "label") {
          return <div key={entry.id} role="presentation" className="px-2.5 py-1 text-[11px] font-medium text-[var(--muted-foreground)]">{entry.label}</div>;
        }

        const Icon = entry.icon;
        return (
          <button
            key={entry.id}
            id={`${menuId}-${entry.id}`}
            type="button"
            role={entry.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={entry.checked}
            disabled={entry.disabled}
            tabIndex={-1}
            onMouseDown={event => event.preventDefault()}
            onPointerEnter={event => {
              if (event.pointerType !== "touch") setActiveId(entry.disabled ? null : entry.id);
            }}
            onClick={() => void selectItem(entry)}
            className={cn(
              "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] outline-none disabled:cursor-default disabled:opacity-45",
              entry.danger && "text-rose-700 dark:text-rose-400",
              activeItem?.id === entry.id && (entry.danger ? "bg-rose-500/12" : "bg-[var(--sidebar-row-hover)]"),
            )}
          >
            {Icon && <span aria-hidden="true" className="shrink-0"><Icon className="size-3.5" /></span>}
            <span className="min-w-0 flex-1">
              <span className="block [overflow-wrap:anywhere]">{entry.label}</span>
              {entry.description && <span className="block text-[11px] text-[var(--muted-foreground)] [overflow-wrap:anywhere]">{entry.description}</span>}
            </span>
            {entry.checked ? (
              <Check aria-hidden="true" className="size-3.5 shrink-0 text-[var(--accent)]" />
            ) : entry.shortcut && <Kbd className="shrink-0">{entry.shortcut}</Kbd>}
          </button>
        );
      })}
    </div>
  );
}
