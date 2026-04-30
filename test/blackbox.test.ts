
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { BlackboxRecorder, formatBlackboxStatusPlain, summarizePromptInput } from "../src/blackbox.js";

describe("BlackboxRecorder", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "telecodex-blackbox-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("records lifecycle events and clears active turn on success", async () => {
    const recorder = new BlackboxRecorder(dir, { hungTurnMs: 60_000 });
    const turn = recorder.startTurn({
      contextKey: "167900672",
      chatId: 167900672,
      fromId: 1,
      messageId: 10,
      updateId: 20,
      threadId: "thread-1",
      workspace: "/workspace",
      launchProfileId: "workspace",
      launchProfileLabel: "Workspace Write",
      launchProfileBehavior: "workspace-write / on-request",
      sandboxMode: "workspace-write",
      approvalPolicy: "on-request",
      input: summarizePromptInput("hello secret=shh"),
    });

    await recorder.record(turn.turnId, "codex_start");
    await recorder.record(turn.turnId, "first_delta", { deltaChars: 5 });
    await recorder.finish(turn.turnId, "done", { outputChars: 5 });

    const active = await readdir(path.join(dir, "blackbox", "active"));
    expect(active).toHaveLength(0);

    const completed = await readFile(path.join(dir, "blackbox", "completed", `${turn.turnId}.json`), "utf8");
    expect(completed).toContain('"status": "done"');

    const status = await recorder.status();
    expect(status.ok).toBe(true);
    expect(status.recentEvents.map((event) => event.phase)).toContain("codex_start");
  });

  it("marks long active turns as hung", async () => {
    const recorder = new BlackboxRecorder(dir, { hungTurnMs: 1 });
    recorder.startTurn({
      contextKey: "ctx",
      chatId: 1,
      workspace: "/workspace",
      launchProfileId: "workspace",
      launchProfileLabel: "Workspace Write",
      launchProfileBehavior: "workspace-write / on-request",
      sandboxMode: "workspace-write",
      approvalPolicy: "on-request",
      input: summarizePromptInput("hello"),
    });
    await new Promise((resolve) => setTimeout(resolve, 5));

    const status = await recorder.status();

    expect(status.ok).toBe(false);
    expect(status.hungCount).toBe(1);
    expect(formatBlackboxStatusPlain(status)).toContain("HUNG");
  });

  it("summarizes and redacts prompt previews", () => {
    const summary = summarizePromptInput("please use token=super-secret and sk-abc1234567890");

    expect(summary.textLength).toBeGreaterThan(0);
    expect(summary.textSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(summary.textPreview).toContain("token=[REDACTED]");
    expect(summary.textPreview).toContain("[REDACTED_OPENAI_KEY]");
  });
});
