import { describe, expect, it } from "vitest";

import { buildMaintenancePrompt, classifyMaintenanceIssue } from "../src/maintenance-agent.js";

describe("maintenance-agent", () => {
  it("classifies NAS / arr stack problems", () => {
    const analysis = classifyMaintenanceIssue("qBittorrent slowed down after a Gluetun restart");

    expect(analysis.subsystem).toBe("nas-arr");
    expect(analysis.label).toBe("NAS / arr stack");
    expect(analysis.confidence).toBe("high");
    expect(analysis.signals).toContain("qbittorrent");
    expect(analysis.memoryFiles).toContain("shared/qbittorrent-speed-regression-may-2026.md");
  });

  it("classifies TeleCodex problems", () => {
    const analysis = classifyMaintenanceIssue("TeleCodex keeps restarting on boot");

    expect(analysis.subsystem).toBe("telecodex");
    expect(analysis.memoryFiles).toContain("project-telecodex-setup.md");
  });

  it("falls back to general when no keywords match", () => {
    const analysis = classifyMaintenanceIssue("something odd is happening");

    expect(analysis.subsystem).toBe("general");
    expect(analysis.confidence).toBe("low");
    expect(analysis.signals).toEqual([]);
  });

  it("builds a prompt with subsystem and memory hints", () => {
    const prompt = buildMaintenancePrompt("Home Assistant automation is broken");

    expect(prompt).toContain("Likely subsystem: Home Assistant");
    expect(prompt).toContain("shared/home_assistant.md");
    expect(prompt).toContain("Problem:");
    expect(prompt).toContain("Home Assistant automation is broken");
  });
});