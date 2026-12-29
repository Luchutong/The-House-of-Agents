import {
  defaultProviderInstanceRole,
  type ProviderEscalationDefaults,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceRole,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { readCustomModelEntries, toCustomModelSetting } from "@t3tools/shared/model";
import { T, useGT } from "gt-react";
import { CheckIcon, KeyRoundIcon, ServerIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const DEEPSEEK_BASE_URL = "https://api.deepseek.com/anthropic";
const DEEPSEEK_DEFAULT_MODEL = "deepseek-chat";
const DEEPSEEK_CUSTOM_MODELS = [
  { slug: "deepseek-chat", displayName: "DeepSeek Chat" },
  { slug: "deepseek-reasoner", displayName: "DeepSeek Reasoner" },
] as const;

const CLAUDE_PRESET_ENV_KEYS = new Set([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  "API_TIMEOUT_MS",
]);

function readEnvValue(
  env: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  name: string,
): string {
  const entry = env?.findLast((item) => item.name === name);
  return typeof entry?.value === "string" ? entry.value : "";
}

function hasStoredEnvSecret(
  env: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  name: string,
): boolean {
  const entry = env?.findLast((item) => item.name === name);
  if (!entry) return false;
  if (entry.valueRedacted) return true;
  return typeof entry.value === "string" ? entry.value.trim().length > 0 : true;
}

function upsertEnvVars(
  current: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
  updates: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  removeKeys: ReadonlySet<string> = new Set(),
): Array<ProviderInstanceEnvironmentVariable> {
  const updateNames = new Set(updates.map((entry) => entry.name));
  const kept = (current ?? []).filter(
    (entry) => !updateNames.has(entry.name) && !removeKeys.has(entry.name),
  );
  return [...kept, ...updates];
}

export function ProviderRoleSection({
  instance,
  models,
  readOnly,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => void;
}) {
  const gt = useGT();
  const role: ProviderInstanceRole = instance.role ?? defaultProviderInstanceRole(instance.driver);
  const defaults: ProviderEscalationDefaults = instance.escalationDefaults ?? {};

  const commitRole = (next: string | null) => {
    if (next !== "primary" && next !== "escalation" && next !== "general") return;
    if (next === role) return;
    onUpdate({
      ...instance,
      role: next,
    });
  };

  const commitEscalationDefaults = (patch: Partial<ProviderEscalationDefaults>) => {
    const merged: Record<string, string> = {};
    const nextModel = (patch.model !== undefined ? patch.model : defaults.model)?.trim();
    const nextEffort = (
      patch.reasoningEffort !== undefined ? patch.reasoningEffort : defaults.reasoningEffort
    )?.trim();
    const nextDesc = (
      patch.description !== undefined ? patch.description : defaults.description
    )?.trim();
    if (nextModel) merged.model = nextModel;
    if (nextEffort) merged.reasoningEffort = nextEffort;
    if (nextDesc) merged.description = nextDesc;
    const { escalationDefaults: _removed, ...rest } = instance;
    onUpdate(
      Object.keys(merged).length === 0
        ? rest
        : { ...rest, escalationDefaults: merged as ProviderEscalationDefaults },
    );
  };

  return (
    <SettingsSection
      title={gt`Orchestration tier`}
      description={
        <T>
          Assign this instance as a primary executor or an escalation expert for side-chat subagent
          dispatch.
        </T>
      }
      inert={readOnly}
      aria-disabled={readOnly || undefined}
      className={readOnly ? "opacity-50 select-none" : undefined}
    >
      <SettingsRow
        title={gt`Agent role`}
        description={
          role === "primary" ? (
            <T>Main high-throughput solver for day-to-day execution and tool loops.</T>
          ) : role === "escalation" ? (
            <T>Frontier subscription expert invoked via side-chat subagent escalation.</T>
          ) : (
            <T>General-purpose provider instance.</T>
          )
        }
        control={
          <Select value={role} disabled={readOnly} onValueChange={commitRole}>
            <SelectTrigger size="sm" aria-label={gt`Agent role`}>
              <SelectValue>
                {role === "primary"
                  ? gt`Primary executor`
                  : role === "escalation"
                    ? gt`Escalation expert`
                    : gt`General`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value="primary">
                <T>Primary executor</T>
              </SelectItem>
              <SelectItem hideIndicator value="escalation">
                <T>Escalation expert</T>
              </SelectItem>
              <SelectItem hideIndicator value="general">
                <T>General</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      {role === "escalation" ? (
        <>
          <SettingsRow
            title={gt`Preferred escalation model`}
            description={
              <T>Default model suggested to side chats when escalating to this expert.</T>
            }
            control={
              <DraftInput
                size="sm"
                className="w-56"
                value={defaults.model ?? ""}
                placeholder={models[0]?.slug ?? gt`e.g. gpt-5.4 / gemini-3-pro`}
                onCommit={(value) => commitEscalationDefaults({ model: value })}
                spellCheck={false}
              />
            }
          />
          <SettingsRow
            title={gt`Specialty note`}
            description={
              <T>Short hint shown to side chats (e.g. "Complex heap/pwn, crypto math, reverse").</T>
            }
            control={
              <DraftInput
                size="sm"
                className="w-64"
                value={defaults.description ?? ""}
                placeholder={gt`e.g. Deep reasoning, crypto & exploit chains`}
                onCommit={(value) => commitEscalationDefaults({ description: value })}
              />
            }
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

export function ClaudeApiPresetSection({
  instance,
  readOnly,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => void;
}) {
  const gt = useGT();
  const currentBaseUrl = readEnvValue(instance.environment, "ANTHROPIC_BASE_URL").trim();
  const currentModel = readEnvValue(instance.environment, "ANTHROPIC_MODEL").trim();
  const hasToken =
    hasStoredEnvSecret(instance.environment, "ANTHROPIC_AUTH_TOKEN") ||
    hasStoredEnvSecret(instance.environment, "ANTHROPIC_API_KEY");
  const isCustomApi = currentBaseUrl.length > 0;
  const isDeepSeek = currentBaseUrl.toLowerCase().includes("deepseek.com");

  const [baseUrlInput, setBaseUrlInput] = useState(currentBaseUrl || DEEPSEEK_BASE_URL);
  const [modelInput, setModelInput] = useState(currentModel || DEEPSEEK_DEFAULT_MODEL);
  const [tokenInput, setTokenInput] = useState("");

  const applyCustomEndpoint = (options: {
    readonly baseUrl: string;
    readonly model: string;
    readonly token: string;
    readonly includeDeepSeekModels: boolean;
    readonly presetLabel: string;
  }) => {
    const baseUrl = options.baseUrl.trim();
    const model = options.model.trim() || DEEPSEEK_DEFAULT_MODEL;
    if (!baseUrl) {
      toastManager.add({ type: "error", title: gt`Base URL is required` });
      return;
    }
    const envUpdates: ProviderInstanceEnvironmentVariable[] = [
      { name: "ANTHROPIC_BASE_URL", value: baseUrl, sensitive: false },
      { name: "ANTHROPIC_MODEL", value: model, sensitive: false },
      { name: "ANTHROPIC_SMALL_FAST_MODEL", value: model, sensitive: false },
      { name: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", value: "1", sensitive: false },
      { name: "API_TIMEOUT_MS", value: "600000", sensitive: false },
    ];
    const trimmedToken = options.token.trim();
    if (trimmedToken.length > 0) {
      envUpdates.push({ name: "ANTHROPIC_AUTH_TOKEN", value: trimmedToken, sensitive: true });
    }
    const nextEnv = upsertEnvVars(
      instance.environment,
      envUpdates,
      trimmedToken.length > 0 ? new Set(["ANTHROPIC_API_KEY"]) : new Set(),
    );

    const rawConfig =
      typeof instance.config === "object" && instance.config !== null
        ? (instance.config as Record<string, unknown>)
        : {};
    const existingCustom = readCustomModelEntries(rawConfig.customModels);
    const bySlug = new Map(existingCustom.map((entry) => [entry.slug, entry] as const));
    if (options.includeDeepSeekModels) {
      for (const entry of DEEPSEEK_CUSTOM_MODELS) {
        if (!bySlug.has(entry.slug)) {
          bySlug.set(entry.slug, {
            slug: entry.slug,
            name: entry.displayName,
            capabilities: null,
          });
        }
      }
    }
    if (model && !bySlug.has(model)) {
      bySlug.set(model, { slug: model, name: model, capabilities: null });
    }
    const nextCustomModels = [...bySlug.values()].map(toCustomModelSetting);

    onUpdate({
      ...instance,
      role: instance.role ?? "primary",
      environment: nextEnv,
      config: {
        ...rawConfig,
        customModels: nextCustomModels,
      },
    });
    setTokenInput("");
    toastManager.add({
      type: "success",
      title: gt`Applied ${{ preset: options.presetLabel }} profile`,
    });
  };

  const applyDeepSeekPreset = () => {
    setBaseUrlInput(DEEPSEEK_BASE_URL);
    setModelInput(DEEPSEEK_DEFAULT_MODEL);
    applyCustomEndpoint({
      baseUrl: DEEPSEEK_BASE_URL,
      model: DEEPSEEK_DEFAULT_MODEL,
      token: tokenInput,
      includeDeepSeekModels: true,
      presetLabel: "DeepSeek",
    });
  };

  const resetToOfficialSubscription = () => {
    const nextEnv = (instance.environment ?? []).filter(
      (entry) => !CLAUDE_PRESET_ENV_KEYS.has(entry.name),
    );
    onUpdate({
      ...instance,
      environment: nextEnv,
    });
    setTokenInput("");
    toastManager.add({
      type: "success",
      title: gt`Switched back to official Claude sign-in`,
    });
  };

  return (
    <SettingsSection
      title={gt`API endpoint & DeepSeek preset`}
      description={
        <T>
          Connect Claude Code to DeepSeek or any Anthropic-compatible API key endpoint without
          requiring an official Anthropic subscription.
        </T>
      }
      inert={readOnly}
      aria-disabled={readOnly || undefined}
      className={readOnly ? "opacity-50 select-none" : undefined}
      headerAction={
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant={isDeepSeek ? "default" : "outline"}
            disabled={readOnly}
            onClick={applyDeepSeekPreset}
          >
            <ServerIcon aria-hidden className="size-3.5" />
            <T>DeepSeek preset</T>
          </Button>
          {isCustomApi ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={readOnly}
              onClick={resetToOfficialSubscription}
            >
              <T>Use official login</T>
            </Button>
          ) : null}
        </div>
      }
    >
      <SettingsRow
        title={gt`Connection mode`}
        description={
          isDeepSeek ? (
            <T>Connected to DeepSeek Anthropic-compatible API.</T>
          ) : isCustomApi ? (
            <T>Connected to custom Anthropic-compatible API endpoint.</T>
          ) : (
            <T>Using official Claude Code subscription sign-in.</T>
          )
        }
        control={
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs",
              isCustomApi
                ? "border-success/35 bg-success/10 text-success"
                : "border-border/70 bg-muted/40 text-muted-foreground",
            )}
          >
            {isCustomApi ? <CheckIcon aria-hidden className="size-3" /> : null}
            {isDeepSeek ? gt`DeepSeek API` : isCustomApi ? gt`Custom API` : gt`Subscription`}
          </span>
        }
      />
      <SettingsRow
        title={gt`Base URL`}
        description={<T>Anthropic-compatible API base URL (e.g. DeepSeek).</T>}
        control={
          <Input
            size="sm"
            className="w-64"
            value={baseUrlInput}
            onChange={(event) => setBaseUrlInput(event.target.value)}
            placeholder={DEEPSEEK_BASE_URL}
            disabled={readOnly}
            spellCheck={false}
          />
        }
      />
      <SettingsRow
        title={gt`Default model`}
        description={
          <T>Model slug sent as ANTHROPIC_MODEL (e.g. deepseek-chat / deepseek-reasoner).</T>
        }
        control={
          <Input
            size="sm"
            className="w-64"
            value={modelInput}
            onChange={(event) => setModelInput(event.target.value)}
            placeholder={DEEPSEEK_DEFAULT_MODEL}
            disabled={readOnly}
            spellCheck={false}
          />
        }
      />
      <SettingsRow
        title={gt`API key / Auth token`}
        description={
          hasToken ? (
            <T>Stored securely as a redacted secret. Enter a new key to rotate it.</T>
          ) : (
            <T>Stored securely in the local secret store as ANTHROPIC_AUTH_TOKEN.</T>
          )
        }
        control={
          <div className="flex items-center gap-2">
            <Input
              size="sm"
              type="password"
              className="w-56"
              value={tokenInput}
              onChange={(event) => setTokenInput(event.target.value)}
              placeholder={hasToken ? gt`Saved secret (enter new key to rotate)` : "sk-..."}
              disabled={readOnly}
              autoComplete="off"
              spellCheck={false}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={readOnly}
              onClick={() =>
                applyCustomEndpoint({
                  baseUrl: baseUrlInput,
                  model: modelInput,
                  token: tokenInput,
                  includeDeepSeekModels: baseUrlInput.toLowerCase().includes("deepseek.com"),
                  presetLabel: baseUrlInput.toLowerCase().includes("deepseek.com")
                    ? gt`DeepSeek`
                    : gt`Custom API`,
                })
              }
            >
              <KeyRoundIcon aria-hidden className="size-3.5" />
              <T>Save</T>
            </Button>
          </div>
        }
      />
    </SettingsSection>
  );
}
