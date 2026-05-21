import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  collectArtifactReport,
  collectArtifacts,
  createArtifactArchive,
  ensureOutDir,
  formatArtifactSummary,
} from "../src/artifacts.js";

describe("ensureOutDir", () => {
  const testDir = path.join(tmpdir(), `telecodex-art-${randomUUID()}`);

  afterEach(async () => {
    await rm(testDir, { recursive: true, force: true }).catch(() => {});
  });

  it("creates the output directory", async () => {
    const dir = path.join(testDir, "out");
    await ensureOutDir(dir);
    expect(existsSync(dir)).toBe(true);
  });
});

describe("collectArtifacts", () => {
  const testDir = path.join(tmpdir(), `telecodex-collect-${randomUUID()}`);

  afterEach(async () => {
    await rm(testDir, { recursive: true, force: true }).catch(() => {});
  });

  it("returns empty array for nonexistent directory", async () => {
    const missingDir = path.join(testDir, "missing");
    expect(await collectArtifacts(missingDir)).toEqual([]);
  });

  it("collects files from the output directory", async () => {
    mkdirSync(testDir, { recursive: true });
    writeFileSync(path.join(testDir, "output.txt"), "result");
    writeFileSync(path.join(testDir, "data.json"), '{"key": "value"}');

    const artifacts = await collectArtifacts(testDir);
    expect(artifacts).toHaveLength(2);
    expect(artifacts.map((artifact) => artifact.name)).toEqual(["data.json", "output.txt"]);
  });

  it("skips hidden files and temp files", async () => {
    mkdirSync(testDir, { recursive: true });
    writeFileSync(path.join(testDir, ".hidden"), "nope");
    writeFileSync(path.join(testDir, "backup.tmp"), "nope");
    writeFileSync(path.join(testDir, "backup~"), "nope");
    writeFileSync(path.join(testDir, "good.txt"), "yes");
    writeFileSync(path.join(testDir, "__init__.py"), "yes");

    const artifacts = await collectArtifacts(testDir);
    expect(artifacts).toHaveLength(2);
    expect(artifacts.map((a) => a.name)).toEqual(["__init__.py", "good.txt"]);
  });

  it("skips files exceeding max size", async () => {
    mkdirSync(testDir, { recursive: true });
    writeFileSync(path.join(testDir, "small.txt"), "ok");
    writeFileSync(path.join(testDir, "big.bin"), Buffer.alloc(1024));

    const artifacts = await collectArtifacts(testDir, 512);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.name).toBe("small.txt");
  });

  it("tracks skipped oversize files in the artifact report", async () => {
    mkdirSync(testDir, { recursive: true });
    writeFileSync(path.join(testDir, "small.txt"), "ok");
    writeFileSync(path.join(testDir, "big.bin"), Buffer.alloc(1024));

    const report = await collectArtifactReport(testDir, 512);
    expect(report.artifacts).toHaveLength(1);
    expect(report.skippedCount).toBe(1);
  });

  it("rejects symlinks that point outside the output directory", async () => {
    const outDir = path.join(testDir, "out");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, "safe.txt"), "safe");
    writeFileSync(path.join(testDir, "secret.txt"), "secret");
    symlinkSync(path.join(testDir, "secret.txt"), path.join(outDir, "leak.txt"));

    const report = await collectArtifactReport(outDir);

    expect(report.artifacts.map((artifact) => artifact.name)).toEqual(["safe.txt"]);
    expect(report.skippedCount).toBe(1);
  });

  it("caps artifact count and reports skipped files", async () => {
    mkdirSync(testDir, { recursive: true });
    writeFileSync(path.join(testDir, "a.txt"), "a");
    writeFileSync(path.join(testDir, "b.txt"), "b");
    writeFileSync(path.join(testDir, "c.txt"), "c");

    const report = await collectArtifactReport(testDir, {
      maxArtifactCount: 2,
      maxFileSize: 1024,
      maxTotalBytes: 1024,
    });

    expect(report.artifacts.map((artifact) => artifact.name)).toEqual(["a.txt", "b.txt"]);
    expect(report.skippedCount).toBe(1);
    expect(report.truncated).toBe(true);
  });

  it("caps aggregate artifact bytes and reports skipped files", async () => {
    mkdirSync(testDir, { recursive: true });
    writeFileSync(path.join(testDir, "a.txt"), "1234");
    writeFileSync(path.join(testDir, "b.txt"), "5678");

    const report = await collectArtifactReport(testDir, {
      maxArtifactCount: 10,
      maxFileSize: 1024,
      maxTotalBytes: 4,
    });

    expect(report.artifacts.map((artifact) => artifact.name)).toEqual(["a.txt"]);
    expect(report.skippedCount).toBe(1);
    expect(report.truncated).toBe(true);
  });

  it("creates a zip archive fallback for collected artifacts", async () => {
    mkdirSync(testDir, { recursive: true });
    writeFileSync(path.join(testDir, "a.txt"), "alpha");
    writeFileSync(path.join(testDir, "b.txt"), "bravo");
    const report = await collectArtifactReport(testDir);

    const archive = await createArtifactArchive(testDir, report.artifacts, "bundle.zip");

    expect(archive.name).toBe("bundle.zip");
    expect(archive.sizeBytes).toBeGreaterThan(0);
    const header = await readFile(archive.localPath);
    expect(header.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  });

  it("keeps archive fallback output inside the output directory", async () => {
    mkdirSync(testDir, { recursive: true });
    writeFileSync(path.join(testDir, "a.txt"), "alpha");
    const report = await collectArtifactReport(testDir);

    const archive = await createArtifactArchive(testDir, report.artifacts, "../bundle.zip");

    expect(archive.name).toBe("bundle.zip");
    expect(path.dirname(archive.localPath)).toBe(testDir);
  });
});

describe("formatArtifactSummary", () => {
  it("returns empty string when no artifacts", () => {
    expect(formatArtifactSummary([], 0)).toBe("");
  });

  it("formats single artifact", () => {
    const artifacts = [{ name: "out.txt", localPath: "/tmp/out.txt", sizeBytes: 100 }];
    expect(formatArtifactSummary(artifacts, 0)).toContain("1 artifact generated");
  });

  it("formats multiple artifacts", () => {
    const artifacts = [
      { name: "a.txt", localPath: "/tmp/a.txt", sizeBytes: 100 },
      { name: "b.txt", localPath: "/tmp/b.txt", sizeBytes: 200 },
    ];
    expect(formatArtifactSummary(artifacts, 0)).toContain("2 artifacts generated");
  });

  it("reports skipped files", () => {
    expect(formatArtifactSummary([], 3)).toContain("3 files not sent");
  });

  it("reports zip fallback", () => {
    const artifacts = [{ name: "bundle.zip", localPath: "/tmp/bundle.zip", sizeBytes: 100 }];
    expect(formatArtifactSummary(artifacts, 2, { archived: true })).toContain("Artifacts packaged into 1 ZIP");
  });
});
