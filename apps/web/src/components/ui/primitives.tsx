import { cva, type VariantProps } from "class-variance-authority";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { Check, Copy, X } from "lucide-react";
import { useEffect, useMemo, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import type { SessionStatus } from "@hoa/contracts";
import { cn } from "../../lib/cn";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border font-medium whitespace-nowrap transition-colors outline-none select-none cursor-pointer disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-[var(--accent)] text-[var(--accent-foreground)] shadow-[inset_0_1px_rgba(255,255,255,0.18)] hover:bg-[var(--accent-hover)]",
        secondary:
          "border-[var(--border-strong)] bg-[var(--surface-raised)] text-[var(--foreground)] hover:bg-[var(--sidebar-row-active)]",
        outline:
          "border-[var(--border-strong)] bg-transparent text-[var(--foreground)] hover:bg-[var(--sidebar-row-hover)]",
        ghost:
          "border-transparent bg-transparent text-[var(--foreground)] hover:bg-[var(--sidebar-row-hover)]",
        "ghost-muted":
          "border-transparent bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)]",
        destructive:
          "border-transparent bg-[#e53945] text-white shadow-[inset_0_1px_rgba(255,255,255,0.16)] hover:bg-[#cf2f3b]",
        "destructive-outline":
          "border-rose-500/30 bg-rose-500/10 text-rose-400 hover:border-rose-500/50 hover:bg-rose-500/15",
        warning:
          "border-amber-500/30 bg-amber-500/12 text-amber-300 hover:border-amber-500/50 hover:bg-amber-500/20",
      },
      size: {
        xs: "h-6 px-2 text-[11px] rounded-md",
        sm: "h-7 px-2.5 text-[12px]",
        default: "h-8 px-3 text-[12.5px]",
        icon: "h-7 w-7 p-0",
        "icon-xs": "h-6 w-6 p-0 rounded-md",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2.5 text-[12.5px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none transition-colors focus:border-[var(--accent)]",
        className,
      )}
      {...props}
    />
  );
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2.5 py-2 text-[12.5px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none transition-colors focus:border-[var(--accent)]",
        className,
      )}
      {...props}
    />
  );
}

export function Badge({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "success" | "warning" | "danger";
  className?: string;
}) {
  const tones = {
    neutral: "border-[var(--border-strong)] bg-[var(--surface-raised)] text-[var(--muted-foreground)]",
    accent: "border-[#346bf1]/30 bg-[#346bf1]/12 text-[#7db1ff]",
    success: "border-emerald-500/25 bg-emerald-500/10 text-emerald-400",
    warning: "border-amber-500/30 bg-amber-500/12 text-amber-300",
    danger: "border-rose-500/30 bg-rose-500/12 text-rose-400",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Switch({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed",
        checked
          ? "border-transparent bg-[var(--accent)]"
          : "border-[var(--border-strong)] bg-[var(--input-bg)]",
      )}
    >
      <span
        className={cn(
          "inline-block h-[12px] w-[12px] rounded-full bg-white shadow-xs transition-transform",
          checked ? "translate-x-[16px]" : "translate-x-[2px]",
        )}
      />
    </button>
  );
}

export function StatusDot({ status, className }: { status: SessionStatus; className?: string }) {
  const map: Record<SessionStatus, string> = {
    running: "bg-emerald-400 animate-status-pulse",
    waiting_approval: "bg-amber-400 animate-status-pulse",
    completed_unread: "bg-[#51a2ff]",
    error: "bg-rose-400",
    idle: "bg-zinc-600",
  };
  return <span className={cn("inline-block h-2 w-2 shrink-0 rounded-full", map[status], className)} />;
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex items-center rounded border border-[var(--border-strong)] bg-[var(--surface-raised)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--muted-foreground)]",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function HoaBrandMark({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
      <rect x="1" y="1" width="26" height="26" rx="7" fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeOpacity="0.2" />
      <path d="M7.5 13L14 7.5L20.5 13" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.5 12V19.5H18.5V12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="14" cy="14" r="1.5" fill="#34d399" />
      <circle cx="11.5" cy="17.2" r="1.2" fill="#51a2ff" />
      <circle cx="16.5" cy="17.2" r="1.2" fill="#fbbf24" />
    </svg>
  );
}

export function ModalShell({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  widthClass = "max-w-lg",
  bodyClassName,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  widthClass?: string;
  bodyClassName?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[4px]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={cn("dialog-glass flex max-h-[86vh] w-full flex-col overflow-hidden rounded-2xl", widthClass)}>
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-[14px] font-semibold tracking-tight text-[var(--foreground)]">{title}</h2>
            {subtitle && <p className="mt-0.5 truncate text-[11.5px] text-[var(--muted-foreground)]">{subtitle}</p>}
          </div>
          <Button variant="ghost-muted" size="icon-xs" onClick={onClose} aria-label="关闭">
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-y-auto px-5 py-4", bodyClassName)}>{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface)]/60 px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

marked.setOptions({ gfm: true, breaks: true });

export function MarkdownContent({ content }: { content: string }) {
  const html = useMemo(() => {
    const rendered = marked.parse(content, { async: false });
    return DOMPurify.sanitize(typeof rendered === "string" ? rendered : "");
  }, [content]);

  return <div className="hoa-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}

export function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
      <span>{copied ? "已复制" : label}</span>
    </Button>
  );
}
