import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ApprovalGate, classifyGateRisk, formatGateStatusPlain } from "../src/approval-gate.js";

async function seedRequest(dir: string, id = "gate_test"): Promise<void> {
  const requestsDir = path.join(dir, "gate", "requests");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(requestsDir, { recursive: true }));
  await writeFile(
    path.join(requestsDir, `${id}.json`),
    JSON.stringify({
      id,
      createdAt: "2026-04-30T00:00:00.000Z",
      updatedAt: "2026-04-30T00:00:00.000Z",
      status: "pending",
      title: "restart service",
      command: "systemctl restart telecodex.service",
      risk: "service-control",
    }),
  );
}

describe("ApprovalGate", () => {
  it("classifies dangerous command families", () => {
    expect(classifyGateRisk("rm -rf /tmp/example")).toBe("recursive-delete");
    expect(classifyGateRisk("systemctl restart telecodex.service")).toBe("service-control");
    expect(classifyGateRisk("sudo cat /etc/shadow")).toBe("privilege-escalation");
    expect(classifyGateRisk("git push --force")).toBe("git-history-or-force-push");
  });

  it("lists and approves pending requests", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "telecodex-gate-"));
    await seedRequest(dir);
    const gate = new ApprovalGate(dir);

    expect((await gate.status()).pending).toHaveLength(1);
    const approved = await gate.approve("gate_test", "123");

    expect(approved.status).toBe("approved");
    const stored = JSON.parse(await readFile(path.join(dir, "gate", "requests", "gate_test.json"), "utf8"));
    expect(stored.approvedBy).toBe("123");
    expect((await gate.status()).pending).toHaveLength(0);
  });

  it("renders a readable status", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "telecodex-gate-"));
    await seedRequest(dir);
    const text = formatGateStatusPlain(await new ApprovalGate(dir).status());

    expect(text).toContain("TeleCodex gate status");
    expect(text).toContain("pending: 1");
    expect(text).toContain("gate_test");
  });
});
