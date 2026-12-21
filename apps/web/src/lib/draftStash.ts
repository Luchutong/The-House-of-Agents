export interface PromptStashEntry {
  id: string;
  prompt: string;
  sessionId?: string;
  sessionTitle?: string;
  createdAt: string;
}

const DRAFTS_STORAGE_KEY = "hoa-session-drafts:v1";
const STASH_STORAGE_KEY = "hoa-prompt-stash:v1";
const MAX_STORED_DRAFTS = 60;
const MAX_DRAFT_CHARS = 32_000;
const DRAFT_PERSISTENCE_KEY = "hoa-persist-drafts:v1";
const MAX_STASH_ENTRIES = 30;

export function loadDraftPersistence(): boolean {
  try {
    return localStorage.getItem(DRAFT_PERSISTENCE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveDraftPersistence(enabled: boolean): boolean {
  try {
    if (!enabled) localStorage.removeItem(DRAFTS_STORAGE_KEY);
    localStorage.setItem(DRAFT_PERSISTENCE_KEY, String(enabled));
    return true;
  } catch {
    return false;
  }
}

export function loadPersistedDrafts(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return map;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.length > 0) {
        map.set(k, v.slice(0, MAX_DRAFT_CHARS));
      }
    }
  } catch {
    // Ignore malformed storage.
  }
  return map;
}

export function savePersistedDrafts(drafts: Map<string, string>): void {
  try {
    const entries = [...drafts.entries()]
      .filter(([, value]) => value.length > 0)
      .slice(-MAX_STORED_DRAFTS)
      .map(([key, value]) => [key, value.slice(0, MAX_DRAFT_CHARS)] as const);
    if (entries.length === 0) {
      localStorage.removeItem(DRAFTS_STORAGE_KEY);
      return;
    }
    localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadPromptStash(): PromptStashEntry[] {
  try {
    const raw = localStorage.getItem(STASH_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is PromptStashEntry =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof (item as PromptStashEntry).id === "string" &&
            typeof (item as PromptStashEntry).prompt === "string" &&
            typeof (item as PromptStashEntry).createdAt === "string",
        ),
      )
      .slice(0, MAX_STASH_ENTRIES);
  } catch {
    return [];
  }
}

export function savePromptStash(entries: ReadonlyArray<PromptStashEntry>): boolean {
  if (entries.length > MAX_STASH_ENTRIES || entries.some(entry => entry.prompt.length > MAX_DRAFT_CHARS)) return false;
  try {
    if (entries.length === 0) localStorage.removeItem(STASH_STORAGE_KEY);
    else localStorage.setItem(STASH_STORAGE_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

export function createPromptStashEntry(
  prompt: string,
  session?: { id: string; title: string },
): PromptStashEntry {
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    prompt,
    ...(session ? { sessionId: session.id, sessionTitle: session.title } : {}),
    createdAt: new Date().toISOString(),
  };
}
