import { Check, Cpu, Flame, Sparkles, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  checkAgentProtocolCompatibility,
  type AgentType,
  type ModelConnection,
  type ReasoningEffort,
  type ReasoningEffortProfile,
} from "@hoa/contracts";
import { cn } from "../lib/cn";
import { agentName, protocolLabel, reasoningLabel } from "../state";
import { EffortSlider } from "../vendor/effort-slider-core/src/react";
import type { LevelInput, PresetId } from "../vendor/effort-slider-core/src/index";

const SLIDER_PRESET_STORAGE_KEY = "hoa:effort-slider-preset";
const SLIDER_PRESETS: ReadonlyArray<{ id: PresetId; label: string; dot: string }> = [
  { id: "flame", label: "紫焰", dot: "#a857f7" },
  { id: "ember", label: "炽烬", dot: "#e8621f" },
  { id: "synapse", label: "脉络", dot: "#5fa8ff" },
  { id: "frost", label: "寒霜", dot: "#9cd2f0" },
  { id: "plankton", label: "萤光", dot: "#3fe0c8" },
];

function loadSliderPreset(): PresetId {
  try {
    const raw = window.localStorage.getItem(SLIDER_PRESET_STORAGE_KEY);
    if (raw && SLIDER_PRESETS.some(p => p.id === raw)) return raw as PresetId;
  } catch {
    // ignore storage errors
  }
  return "flame";
}

function saveSliderPreset(preset: PresetId) {
  try {
    window.localStorage.setItem(SLIDER_PRESET_STORAGE_KEY, preset);
  } catch {
    // ignore storage errors
  }
}

const EFFORT_INTENSITY: Record<ReasoningEffort, number> = {
  none: 0,
  minimal: 0.18,
  low: 0.3,
  medium: 0.54,
  high: 0.78,
  xhigh: 0.9,
  max: 1,
};

function effortBarColor(effort: ReasoningEffort): string {
  switch (effort) {
    case "none":
      return "#71717a";
    case "minimal":
    case "low":
      return "#60a5fa";
    case "medium":
      return "#6366f1";
    case "high":
      return "#8b5cf6";
    case "xhigh":
      return "#a855f7";
    case "max":
      return "#e879f9";
  }
}

export function EffortSignalBars({
  effort,
  efforts,
  compact = false,
}: {
  effort: ReasoningEffort;
  efforts: readonly ReasoningEffort[];
  compact?: boolean;
}) {
  const count = Math.min(Math.max(efforts.length, 3), 5);
  const idx = Math.max(0, efforts.indexOf(effort));
  const activeCount =
    effort === "none"
      ? 0
      : efforts.length <= 1
        ? count
        : Math.max(1, Math.round(((idx + 1) / efforts.length) * count));
  const color = effortBarColor(effort);

  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex items-end", compact ? "h-2.5 gap-[1.5px]" : "h-3 gap-[2px]")}
    >
      {Array.from({ length: count }, (_, i) => {
        const lit = i < activeCount;
        const heightPct = 36 + ((i + 1) / count) * 64;
        return (
          <span
            key={i}
            className={cn(
              "rounded-full transition-all duration-200 ease-out",
              compact ? "w-[2px]" : "w-[2.5px]",
            )}
            style={{
              height: `${Math.round(heightPct)}%`,
              backgroundColor: lit ? color : "var(--border-strong)",
              opacity: lit ? 0.95 : 0.45,
              transform: lit ? "scaleY(1)" : "scaleY(0.84)",
              transformOrigin: "bottom",
            }}
          />
        );
      })}
    </span>
  );
}

export function AgentBrandIcon({
  agentType,
  className,
}: {
  agentType: AgentType;
  className?: string;
}) {
  if (agentType === "codex") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-emerald-500/20 to-teal-500/20 text-emerald-600 dark:text-emerald-300",
          className,
        )}
      >
        <Terminal className="h-2.5 w-2.5" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-[#346bf1]/20 via-indigo-500/20 to-violet-500/20 text-[#346bf1] dark:text-[#7db1ff]",
        className,
      )}
    >
      <Sparkles className="h-2.5 w-2.5" />
    </span>
  );
}

export function ReasoningEffortSlider({
  profile,
  value,
  theme,
  highlightSeq = 0,
  onChange,
}: {
  profile: ReasoningEffortProfile;
  value: ReasoningEffort;
  theme: "dark" | "light";
  highlightSeq?: number;
  onChange: (effort: ReasoningEffort) => Promise<boolean> | boolean | void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [preset, setPreset] = useState<PresetId>(() => loadSliderPreset());
  const [previewEffort, setPreviewEffort] = useState<ReasoningEffort>(value);

  useEffect(() => {
    setPreviewEffort(value);
  }, [value, profile.efforts]);

  useEffect(() => {
    if (highlightSeq > 0) {
      requestAnimationFrame(() => {
        containerRef.current?.querySelector<HTMLElement>(".es-track")?.focus();
      });
    }
  }, [highlightSeq]);

  const sliderLevels = useMemo<LevelInput[]>(
    () =>
      profile.efforts.map(level => {
        const zh = reasoningLabel[level] ?? level;
        const isDefault = level === profile.defaultEffort;
        return {
          id: level,
          name: zh,
          hint: isDefault ? `${level} · 官方默认` : level,
          intensity: EFFORT_INTENSITY[level] ?? 0.5,
        };
      }),
    [profile.efforts, profile.defaultEffort],
  );

  const cyclePreset = () => {
    const idx = SLIDER_PRESETS.findIndex(p => p.id === preset);
    const next = SLIDER_PRESETS[(idx + 1) % SLIDER_PRESETS.length]!;
    setPreset(next.id);
    saveSliderPreset(next.id);
  };

  if (!profile.supportsReasoning || profile.efforts.length === 0) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/70 px-3 py-2.5">
        <div className="flex items-center justify-between text-[11.5px]">
          <span className="font-medium text-[var(--muted-foreground)]">思考强度</span>
          <span className="text-[11px] text-[var(--muted-foreground)]/75">不支持调节</span>
        </div>
        <p className="mt-1 text-[10.5px] leading-snug text-[var(--muted-foreground)]/80">{profile.note}</p>
      </div>
    );
  }

  const activePresetMeta = SLIDER_PRESETS.find(p => p.id === preset) ?? SLIDER_PRESETS[0]!;
  const activeEffort = profile.efforts.includes(previewEffort) ? previewEffort : value;

  if (profile.efforts.length === 1) {
    const only = profile.efforts[0]!;
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/75 px-3 py-2.5">
        <div className="flex items-center justify-between text-[11.5px]">
          <span className="font-medium text-[var(--foreground)]">思考强度</span>
          <span className="rounded-full border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--foreground)]">
            {reasoningLabel[only] ?? only} · {only}
          </span>
        </div>
        <p className="mt-1 text-[10px] text-[var(--muted-foreground)]">{profile.label}（固定单档）</p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      key={highlightSeq > 0 ? `effort-hl-${highlightSeq}` : "effort-box"}
      className={cn(
        "rounded-xl border border-[var(--border)] bg-[var(--surface)]/80 px-3 py-2.5 transition-colors",
        highlightSeq > 0 && "hoa-section-highlight",
      )}
    >
      {/* Header: live effort readout + WebGL light preset cycler */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-[11.5px] font-medium text-[var(--foreground)]">思考强度</span>
          <span
            key={activeEffort}
            className="hoa-effort-pop inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] font-medium leading-none text-[var(--foreground)]"
          >
            <span>{reasoningLabel[activeEffort] ?? activeEffort}</span>
            <span className="font-mono-code text-[9.5px] text-[var(--muted-foreground)]">{activeEffort}</span>
            {activeEffort === profile.defaultEffort && (
              <span className="text-[9px] text-[var(--muted-foreground)]">· 默认</span>
            )}
          </span>
        </div>

        <button
          type="button"
          onClick={cyclePreset}
          title={`切换光效预设（当前：${activePresetMeta.label}）`}
          className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md border border-transparent px-1.5 text-[10px] text-[var(--muted-foreground)] transition-colors hover:border-[var(--border)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] cursor-pointer"
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: activePresetMeta.dot }}
          />
          <Flame className="h-2.5 w-2.5 opacity-75" />
          <span>{activePresetMeta.label}</span>
        </button>
      </div>

      {/* Open-source MIT effort-slider-core: WebGL2 combustion field + magnetic spring drag */}
      <EffortSlider
        levels={sliderLevels}
        value={value}
        preset={preset}
        theme={theme}
        size="md"
        labels="bottom"
        magnet={0.5}
        label="调节模型思考强度"
        onInput={id => setPreviewEffort(id as ReasoningEffort)}
        onReject={() => setPreviewEffort(value)}
        onChange={async id => {
          const ok = await onChange(id as ReasoningEffort);
          return ok !== false;
        }}
      />

      {/* Subtle vendor preset caption */}
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--border)]/60 pt-1.5 text-[10px] text-[var(--muted-foreground)]">
        <span className="truncate font-medium text-[var(--foreground)]/75">{profile.label}</span>
        <span className="shrink-0 opacity-75">{profile.efforts.length} 档官方预设</span>
      </div>
    </div>
  );
}

export function ComposerModelPopover({
  agentType,
  theme,
  modelConnections,
  selectedModelId,
  reasoningProfile,
  effectiveReasoningEffort,
  effortHighlightSeq = 0,
  onSelectAgent,
  onSelectModel,
  onSelectEffort,
  onOpenModelSettings,
}: {
  agentType: AgentType;
  theme: "dark" | "light";
  modelConnections: ModelConnection[];
  selectedModelId: string | null | undefined;
  reasoningProfile: ReasoningEffortProfile;
  effectiveReasoningEffort: ReasoningEffort;
  effortHighlightSeq?: number;
  onSelectAgent: (agent: AgentType) => void;
  onSelectModel: (modelConnectionId: string) => void;
  onSelectEffort: (effort: ReasoningEffort) => Promise<boolean> | boolean | void;
  onOpenModelSettings: () => void;
}) {
  const agents: readonly AgentType[] = ["claude-code", "codex"];
  const activeAgentIdx = agents.indexOf(agentType);

  return (
    <div
      role="dialog"
      aria-label="模型与思考强度设置"
      className="dropdown-glass hoa-popover-in absolute bottom-9 right-0 z-30 w-[336px] max-w-[calc(100vw-2rem)] rounded-2xl p-2"
    >
      {/* Top animated segmented switch for Agent runtime */}
      <div className="relative grid grid-cols-2 rounded-xl border border-[var(--border)] bg-[var(--input-bg)]/75 p-0.5">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-[9px] bg-[var(--surface)] shadow-xs transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ transform: `translateX(${Math.max(activeAgentIdx, 0) * 100}%)` }}
        />
        {agents.map(agent => {
          const active = agentType === agent;
          return (
            <button
              key={agent}
              type="button"
              onClick={() => {
                if (!active) onSelectAgent(agent);
              }}
              className={cn(
                "relative z-10 inline-flex h-7 items-center justify-center gap-1.5 rounded-[9px] text-[11.5px] font-medium transition-colors cursor-pointer",
                active
                  ? "text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              <AgentBrandIcon agentType={agent} className="h-3.5 w-3.5" />
              <span>{agentName(agent)}</span>
            </button>
          );
        })}
      </div>

      {/* Model list */}
      <div className="mt-2">
        <div className="flex items-center justify-between px-1.5 pb-1 text-[11px] text-[var(--muted-foreground)]">
          <span className="inline-flex items-center gap-1 font-medium">
            <Cpu className="h-3 w-3 opacity-75" />
            <span>模型连接</span>
          </span>
          <button
            type="button"
            onClick={onOpenModelSettings}
            className="text-[11px] text-[var(--accent)] hover:underline dark:text-[#7db1ff] cursor-pointer"
          >
            管理
          </button>
        </div>

        <div className="max-h-52 space-y-0.5 overflow-y-auto pr-0.5">
          {modelConnections.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border)] px-3 py-4 text-center text-[11.5px] text-[var(--muted-foreground)]">
              尚未配置任何模型连接
            </div>
          ) : (
            modelConnections.map(m => {
              const compat = checkAgentProtocolCompatibility(agentType, m.protocol);
              const selected = selectedModelId === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={!compat.compatible}
                  onClick={() => onSelectModel(m.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left transition-colors",
                    compat.compatible
                      ? selected
                        ? "bg-[var(--sidebar-row-active)] cursor-pointer"
                        : "hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                      : "opacity-45 cursor-not-allowed",
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--foreground)]">
                      <span className="truncate">{m.name}</span>
                      {m.capabilities.streaming && m.capabilities.toolCalling && (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" title="已验证兼容" />
                      )}
                    </div>
                    <div className="mt-0.5 truncate font-mono-code text-[10px] text-[var(--muted-foreground)]">
                      {m.modelId} · {protocolLabel[m.protocol]}
                    </div>
                    {!compat.compatible && (
                      <div className="mt-0.5 text-[10px] text-rose-500 dark:text-rose-400">
                        与 {agentName(agentType)} 协议不兼容
                      </div>
                    )}
                  </div>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Codex-style WebGL combustion effort slider */}
      <div className="mt-2 border-t border-[var(--border)]/70 pt-2">
        <ReasoningEffortSlider
          profile={reasoningProfile}
          value={effectiveReasoningEffort}
          theme={theme}
          highlightSeq={effortHighlightSeq}
          onChange={onSelectEffort}
        />
      </div>
    </div>
  );
}
