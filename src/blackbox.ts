
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_PREVIEW_LIMIT = 240;
const MAX_RECENT_EVENTS = 20;

export type BlackboxStatusValue = "running" | "done" | "failed" | "busy_rejected" | "auth_failed" | "thread_failed";

export type BlackboxPromptSummary = {
  kind: "text" | "image" | "document" | "mixed";
  textLength: number;
  textSha256?: string;
  textPreview?: string;
  imageCount?: number;
  stagedFileCount?: number;
  hasStagedFileInstructions?: boolean;
};

export type BlackboxTurnStart = {
  contextKey: string;
  chatId: number | string;
  fromId?: number;
  messageId?: number;
  updateId?: number;
  messageThreadId?: number;
  threadId?: string | null;
  workspace: string;
  launchProfileId: string;
  launchProfileLabel: string;
  launchProfileBehavior: string;
  sandboxMode: string;
  approvalPolicy: string;
  model?: string;
  reasoningEffort?: string;
  input: BlackboxPromptSummary;
};

export type BlackboxEvent = {
  ts: string;
  turnId: string;
  phase: string;
  data?: Record<string, unknown>;
};

export type ActiveTurnRecord = BlackboxTurnStart & {
  turnId: string;
  status: BlackboxStatusValue;
  startedAt: string;
  updatedAt: string;
  lastPhase: string;
  firstDeltaAt?: string;
  completedAt?: string;
  durationMs?: number;
  errorClass?: string;
  errorMessage?: string;
};

export type BlackboxStatus = {
  ok: boolean;
  stateDir: string;
  blackboxDir: string;
  hungTurnMs: number;
  activeCount: number;
  hungCount: number;
  active: Array<ActiveTurnRecord & { ageMs: number; hung: boolean }>;
  corruptActiveCount: number;
  corruptActiveFiles: string[];
  recentEvents: BlackboxEvent[];
};

export class BlackboxRecorder {
  readonly blackboxDir: string;
  readonly eventsDir: string;
  readonly activeDir: string;
  readonly completedDir: string;
  private readonly turnQueues = new Map<string, Promise<void>>();

  constructor(
    readonly stateDir: string,
    readonly options: { enabled?: boolean; hungTurnMs?: number; previewLimit?: number } = {},
  ) {
    this.blackboxDir = path.join(stateDir, "blackbox");
    this.eventsDir = path.join(this.blackboxDir, "events");
    this.activeDir = path.join(this.blackboxDir, "active");
    this.completedDir = path.join(this.blackboxDir, "completed");
  }

  get enabled(): boolean {
    return this.options.enabled !== false;
  }

  get hungTurnMs(): number {
    return this.options.hungTurnMs ?? 15 * 60_000;
  }

  startTurn(meta: BlackboxTurnStart): ActiveTurnRecord {
    const now = nowIso();
    const record: ActiveTurnRecord = {
      ...meta,
      turnId: randomUUID(),
      status: "running",
      startedAt: now,
      updatedAt: now,
      lastPhase: "received",
    };
    void this.enqueueTurnWrite(record.turnId, async () => {
      await this.persistActive(record);
      await this.appendEvent(record.turnId, "received", publicTurnMeta(record));
    }).catch((error) => this.logWriteError(error));
    return record;
  }

  async record(turnId: string, phase: string, data: Record<string, unknown> = {}): Promise<void> {
    if (!this.enabled) return;
    await this.enqueueTurnWrite(turnId, async () => {
      await this.appendEvent(turnId, phase, sanitizePayload(data));
      await this.updateActive(turnId, (record) => {
        record.updatedAt = nowIso();
        record.lastPhase = phase;
        if (phase === "first_delta" && !record.firstDeltaAt) {
          record.firstDeltaAt = record.updatedAt;
        }
        return record;
      });
    });
  }

  async finish(turnId: string, status: BlackboxStatusValue, data: Record<string, unknown> = {}): Promise<void> {
    if (!this.enabled) return;
    await this.enqueueTurnWrite(turnId, async () => {
      const now = nowIso();
      await this.appendEvent(turnId, status, sanitizePayload(data));
      const record = await this.readActive(turnId);
      if (!record) return;
      record.status = status;
      record.updatedAt = now;
      record.completedAt = now;
      record.lastPhase = status;
      record.durationMs = Date.parse(now) - Date.parse(record.startedAt);
      if (typeof data.errorClass === "string") record.errorClass = data.errorClass;
      if (typeof data.errorMessage === "string") record.errorMessage = sanitizeText(data.errorMessage, 500);
      await ensureDir(this.completedDir);
      await writeJsonAtomic(path.join(this.completedDir, `${turnId}.json`), record);
      await unlink(this.activePath(turnId)).catch(() => {});
    });
  }

  async status(): Promise<BlackboxStatus> {
    await this.flushTurnQueues();
    const activeState = await this.listActive();
    const active = activeState.records;
    const now = Date.now();
    const withAges = active.map((record) => {
      const ageMs = Math.max(0, now - Date.parse(record.startedAt));
      return { ...record, ageMs, hung: ageMs >= this.hungTurnMs };
    });
    const recentEvents = await this.readRecentEvents();
    const hungCount = withAges.filter((record) => record.hung).length;
    return {
      ok: hungCount === 0 && activeState.corruptFiles.length === 0,
      stateDir: this.stateDir,
      blackboxDir: this.blackboxDir,
      hungTurnMs: this.hungTurnMs,
      activeCount: withAges.length,
      hungCount,
      active: withAges,
      corruptActiveCount: activeState.corruptFiles.length,
      corruptActiveFiles: activeState.corruptFiles,
      recentEvents,
    };
  }

  private async appendEvent(turnId: string, phase: string, data: Record<string, unknown> = {}): Promise<void> {
    if (!this.enabled) return;
    await ensureDir(this.eventsDir);
    const event: BlackboxEvent = { ts: nowIso(), turnId, phase, data: sanitizePayload(data) };
    const eventPath = path.join(this.eventsDir, `${event.ts.slice(0, 10)}.jsonl`);
    await writeFile(eventPath, `${JSON.stringify(event)}\n`, { encoding: "utf8", flag: "a" });
  }

  private async updateActive(turnId: string, updater: (record: ActiveTurnRecord) => ActiveTurnRecord): Promise<void> {
    const record = await this.readActive(turnId);
    if (!record) return;
    await this.persistActive(updater(record));
  }

  private async persistActive(record: ActiveTurnRecord): Promise<void> {
    if (!this.enabled) return;
    await ensureDir(this.activeDir);
    await writeJsonAtomic(this.activePath(record.turnId), record);
  }

  private async readActive(turnId: string): Promise<ActiveTurnRecord | null> {
    try {
      return JSON.parse(await readFile(this.activePath(turnId), "utf8")) as ActiveTurnRecord;
    } catch {
      return null;
    }
  }

  private async listActive(): Promise<{ records: ActiveTurnRecord[]; corruptFiles: string[] }> {
    try {
      await ensureDir(this.activeDir);
      const files = await readdir(this.activeDir);
      const records: ActiveTurnRecord[] = [];
      const corruptFiles: string[] = [];
      for (const file of files.filter((value) => value.endsWith(".json"))) {
        try {
          records.push(JSON.parse(await readFile(path.join(this.activeDir, file), "utf8")) as ActiveTurnRecord);
        } catch {
          corruptFiles.push(file);
        }
      }
      return {
        records: records.sort((left, right) => left.startedAt.localeCompare(right.startedAt)),
        corruptFiles: corruptFiles.sort(),
      };
    } catch {
      return { records: [], corruptFiles: [] };
    }
  }

  private async readRecentEvents(): Promise<BlackboxEvent[]> {
    try {
      await ensureDir(this.eventsDir);
      const files = (await readdir(this.eventsDir)).filter((value) => value.endsWith(".jsonl")).sort().slice(-3);
      const lines: string[] = [];
      for (const file of files) {
        const body = await readFile(path.join(this.eventsDir, file), "utf8").catch(() => "");
        lines.push(...body.split(/\r?\n/).filter(Boolean));
      }
      return lines.slice(-MAX_RECENT_EVENTS).map((line) => JSON.parse(line) as BlackboxEvent);
    } catch {
      return [];
    }
  }

  private enqueueTurnWrite(turnId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.turnQueues.get(turnId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    this.turnQueues.set(turnId, next.finally(() => {
      if (this.turnQueues.get(turnId) === next) {
        this.turnQueues.delete(turnId);
      }
    }));
    return next;
  }

  private async flushTurnQueues(): Promise<void> {
    await Promise.allSettled([...this.turnQueues.values()]);
  }

  private activePath(turnId: string): string {
    return path.join(this.activeDir, `${turnId}.json`);
  }

  private logWriteError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Blackbox write failed: ${message}`);
  }
}

export function summarizePromptInput(input: string | { text?: string; imagePaths?: string[]; stagedFileInstructions?: string }): BlackboxPromptSummary {
  if (typeof input === "string") {
    return summarizeTextPrompt(input, "text");
  }
  const text = input.text ?? "";
  const hasImages = Boolean(input.imagePaths?.length);
  const hasStaged = Boolean(input.stagedFileInstructions);
  const base = summarizeTextPrompt(text, hasImages && hasStaged ? "mixed" : hasImages ? "image" : hasStaged ? "document" : "mixed");
  if (hasImages) base.imageCount = input.imagePaths?.length ?? 0;
  if (hasStaged) {
    base.hasStagedFileInstructions = true;
    base.stagedFileCount = 1;
  }
  return base;
}

export function formatBlackboxStatusPlain(status: BlackboxStatus): string {
  const lines = [
    `Blackbox: ${status.ok ? "PASS" : "HUNG"}`,
    `Active turns: ${status.activeCount}`,
    `Hung turns: ${status.hungCount}`,
    `Hung threshold: ${Math.round(status.hungTurnMs / 1000)}s`,
  ];
  if (status.corruptActiveCount > 0) {
    lines.push(`Corrupt active files: ${status.corruptActiveCount}`);
    for (const file of status.corruptActiveFiles.slice(0, 5)) {
      lines.push(`- CORRUPT ${file}`);
    }
  }
  for (const record of status.active.slice(0, 5)) {
    lines.push(
      `- ${record.hung ? "HUNG" : "RUNNING"} ${record.turnId.slice(0, 8)} age=${formatDuration(record.ageMs)} phase=${record.lastPhase} thread=${record.threadId ?? "-"}`,
    );
  }
  const last = status.recentEvents.at(-1);
  if (last) {
    lines.push(`Last event: ${last.ts} ${last.phase} ${last.turnId.slice(0, 8)}`);
  }
  return lines.join("\n");
}

export function sanitizeError(error: unknown): { errorClass: string; errorMessage: string } {
  if (error instanceof Error) {
    return { errorClass: error.name || "Error", errorMessage: sanitizeText(error.message, 500) };
  }
  return { errorClass: typeof error, errorMessage: sanitizeText(String(error), 500) };
}

function summarizeTextPrompt(text: string, kind: BlackboxPromptSummary["kind"]): BlackboxPromptSummary {
  const normalized = text.replace(/\s+/g, " ").trim();
  return {
    kind,
    textLength: text.length,
    ...(text ? { textSha256: sha256(text), textPreview: sanitizeText(normalized, DEFAULT_PREVIEW_LIMIT) } : {}),
  };
}

function publicTurnMeta(record: ActiveTurnRecord): Record<string, unknown> {
  return {
    contextKey: record.contextKey,
    chatId: String(record.chatId),
    fromId: record.fromId,
    messageId: record.messageId,
    updateId: record.updateId,
    messageThreadId: record.messageThreadId,
    threadId: record.threadId,
    workspace: record.workspace,
    launchProfileId: record.launchProfileId,
    launchProfileLabel: record.launchProfileLabel,
    launchProfileBehavior: record.launchProfileBehavior,
    sandboxMode: record.sandboxMode,
    approvalPolicy: record.approvalPolicy,
    model: record.model,
    reasoningEffort: record.reasoningEffort,
    input: record.input,
  };
}

function sanitizePayload(data: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(data, (_key, value) => {
    if (typeof value === "string") return sanitizeText(value, 1000);
    return value;
  })) as Record<string, unknown>;
}

function sanitizeText(value: string, limit: number): string {
  const redacted = value
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, "[REDACTED_OPENAI_KEY]")
    .replace(/\b\d{8,12}:[A-Za-z0-9_-]{20,}\b/g, "[REDACTED_TELEGRAM_TOKEN]")
    .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, "$1=[REDACTED]");
  return redacted.length > limit ? `${redacted.slice(0, limit)}…` : redacted;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function nowIso(): string {
  return new Date().toISOString();
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(tmpPath, filePath);
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes}m${rest}s` : `${rest}s`;
}
