
import { mkdtemp, rm, readFile, readdir, writeFile } from "node:fs/promises";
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


  it("serializes concurrent active writes for one turn", async () => {
    const recorder = new BlackboxRecorder(dir, { hungTurnMs: 60_000 });
    const turn = recorder.startTurn({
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

    await Promise.all(Array.from({ length: 25 }, (_, index) => recorder.record(turn.turnId, `tool_${index}`)));
    await recorder.finish(turn.turnId, "done");

    const status = await recorder.status();
    expect(status.ok).toBe(true);
    expect(status.corruptActiveCount).toBe(0);
    expect(await readdir(path.join(dir, "blackbox", "active"))).toHaveLength(0);
  });

  it("fails closed when active files are corrupt", async () => {
    const recorder = new BlackboxRecorder(dir, { hungTurnMs: 60_000 });
    const activeDir = path.join(dir, "blackbox", "active");
    await writeFile(path.join(activeDir, "bad.json"), "{not json", "utf8").catch(async () => {
      await import("node:fs/promises").then(({ mkdir }) => mkdir(activeDir, { recursive: true }));
      await writeFile(path.join(activeDir, "bad.json"), "{not json", "utf8");
    });

    const status = await recorder.status();

    expect(status.ok).toBe(false);
    expect(status.corruptActiveCount).toBe(1);
    expect(formatBlackboxStatusPlain(status)).toContain("Corrupt active files: 1");
  });

  it("summarizes and redacts prompt previews", () => {
    const summary = summarizePromptInput("please use token=super-secret and sk-abc1234567890");

    expect(summary.textLength).toBeGreaterThan(0);
    expect(summary.textSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(summary.textPreview).toContain("token=[REDACTED]");
    expect(summary.textPreview).toContain("[REDACTED_OPENAI_KEY]");
  });
});
