import type { DiscoveredSkill } from "@hoa/contracts";

export type BuiltInSlashCommandId =
  | "btw" | "side" | "fork" | "clear" | "model" | "agent" | "effort"
  | "mcp" | "terminal" | "new" | "find" | "reload-skills";

export type ComposerTrigger =
  | { kind: "slash"; query: string; start: number; end: number }
  | { kind: "mention"; query: string; start: number; end: number };

type BuiltInCommandItem = {
  id: string;
  type: "builtin";
  command: BuiltInSlashCommandId;
  trigger: string;
  label: string;
  usage: string;
  description: string;
  badge?: string;
  takesArgs?: boolean;
};

export type ComposerCommandItem =
  | BuiltInCommandItem
  | { id: string; type: "skill"; skill: DiscoveredSkill; trigger: string; label: string; description: string; badge: string }
  | { id: string; type: "file"; path: string; label: string; description: string };

export const BUILTIN_SLASH_COMMANDS: readonly BuiltInCommandItem[] = ([
  { command: "btw", usage: "/btw <问题>", description: "并行开启侧聊，在主会话继续运行时提问。", badge: "并发", takesArgs: true },
  { command: "side", usage: "/side <问题>", description: "在侧栏开启并行会话，可带上第一个问题。", badge: "并发", takesArgs: true },
  { command: "fork", usage: "/fork", description: "从当前会话创建分支，沿用已有上下文。" },
  { command: "clear", usage: "/clear", description: "清空当前会话的上下文。" },
  { command: "model", usage: "/model", description: "选择当前会话使用的模型。" },
  { command: "agent", usage: "/agent", description: "选择当前会话使用的 Agent。" },
  { command: "effort", usage: "/effort", description: "调整当前会话的推理强度。" },
  { command: "mcp", usage: "/mcp", description: "查看和管理当前会话的 MCP 服务。" },
  { command: "terminal", usage: "/terminal", description: "打开当前工作区的终端面板。" },
  { command: "new", usage: "/new", description: "在当前工作区创建一个新会话。" },
  { command: "find", usage: "/find", description: "在当前会话中搜索消息。" },
  { command: "reload-skills", usage: "/reload-skills", description: "重新扫描磁盘并热重载当前工作区的 Skill 列表。" },
] satisfies Omit<BuiltInCommandItem, "id" | "type" | "trigger" | "label">[]).map(item => ({
  ...item,
  id: `builtin:${item.command}`,
  type: "builtin",
  trigger: `/${item.command}`,
  label: `/${item.command}`,
}));

const skillBadges: Record<DiscoveredSkill["source"], string> = {
  workspace: "工作区",
  claude_user: "Claude",
  codex_user: "Codex",
  agents_user: "Agents",
};

function commandName(value: string) {
  return value.replace(/^\//, "").toLowerCase();
}

export function detectComposerTrigger(text: string, cursor: number): ComposerTrigger | null {
  const end = Math.max(0, Math.min(cursor, text.length));
  const beforeCursor = text.slice(0, end);
  if (beforeCursor.startsWith("/") && !/\s/.test(beforeCursor)) {
    return { kind: "slash", query: beforeCursor.slice(1), start: 0, end };
  }

  const mention = /(?:^|\s)@([^\s]*)$/.exec(beforeCursor);
  if (mention) {
    const query = mention[1] ?? "";
    return { kind: "mention", query, start: end - query.length - 1, end };
  }
  return null;
}

export function filterSlashItems(query: string, skills: readonly DiscoveredSkill[]): ComposerCommandItem[] {
  const needle = commandName(query.trim());
  const items = [
    ...BUILTIN_SLASH_COMMANDS,
    ...skills.map(skill => {
      const trigger = `/${skill.slashName.replace(/^\//, "")}`;
      return {
        id: `skill:${skill.id}`,
        type: "skill",
        skill,
        trigger,
        label: trigger,
        description: skill.description,
        badge: skillBadges[skill.source],
      } as const;
    }),
  ];
  if (!needle) return items;

  const exact: ComposerCommandItem[] = [];
  const prefix: ComposerCommandItem[] = [];
  const substring: ComposerCommandItem[] = [];
  for (const item of items) {
    const triggerName = commandName(item.trigger);
    const displayName = item.type === "skill" ? commandName(item.skill.name) : triggerName;
    if (triggerName === needle || displayName === needle) exact.push(item);
    else if (triggerName.startsWith(needle) || displayName.startsWith(needle)) prefix.push(item);
    else if (triggerName.includes(needle) || displayName.includes(needle) || item.description.toLowerCase().includes(needle)) {
      substring.push(item);
    }
  }
  return [...exact, ...prefix, ...substring];
}

export function parseSubmittedSlashCommand(
  text: string,
  skills: readonly DiscoveredSkill[],
): { kind: "builtin"; command: BuiltInSlashCommandId; args: string }
  | { kind: "skill"; skill: DiscoveredSkill; args: string }
  | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const rawName = match?.[1];
  if (!rawName) return null;

  const name = rawName.toLowerCase();
  const args = match[2]?.trim() ?? "";
  const builtin = BUILTIN_SLASH_COMMANDS.find(item => item.command === name);
  if (builtin) return { kind: "builtin", command: builtin.command, args };

  const skill = skills.find(item => commandName(item.slashName) === name);
  return skill ? { kind: "skill", skill, args } : null;
}

export function applyComposerCompletion(
  text: string,
  trigger: ComposerTrigger,
  item: ComposerCommandItem,
): { nextText: string; nextCursor: number; executeImmediately: boolean } {
  const token = item.type === "file" ? `@${item.path}` : item.trigger;
  // Replace the full token when completion starts from a caret in its middle.
  // The remainder of the draft, including any arguments, stays in place.
  const afterCursor = text.slice(trigger.end);
  const tokenTail = /^\S*/.exec(afterCursor)?.[0] ?? "";
  const suffix = afterCursor.slice(tokenTail.length);
  const executeImmediately = item.type === "builtin" && !item.takesArgs && !suffix.trim();
  const beforeToken = text.slice(0, trigger.start);
  if (executeImmediately) {
    const nextText = beforeToken + token;
    return { nextText, nextCursor: nextText.length, executeImmediately };
  }

  const gap = /^\s/.test(suffix) ? "" : " ";
  const completed = beforeToken + token + gap;
  const nextCursor = completed.length + (gap ? 0 : 1);
  return { nextText: completed + suffix, nextCursor, executeImmediately };
}
