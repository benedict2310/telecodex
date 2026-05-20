export type MaintenanceSubsystem =
  | "telecodex"
  | "nas-arr"
  | "home-assistant"
  | "barron"
  | "kalshi"
  | "shell"
  | "general";

export type MaintenanceConfidence = "high" | "medium" | "low";

export interface MaintenanceAnalysis {
  subsystem: MaintenanceSubsystem;
  label: string;
  confidence: MaintenanceConfidence;
  signals: string[];
  memoryFiles: string[];
  starterChecks: string[];
}

interface MaintenanceRule {
  subsystem: MaintenanceSubsystem;
  label: string;
  confidence: MaintenanceConfidence;
  keywords: string[];
  memoryFiles: string[];
  starterChecks: string[];
}

const MAINTENANCE_RULES: MaintenanceRule[] = [
  {
    subsystem: "telecodex",
    label: "TeleCodex / Claude Channels",
    confidence: "high",
    keywords: [
      "telecodex",
      "claude channels",
      "claude-code",
      "claude code",
      "telegram bot",
      "codex bot",
      "startup health",
    ],
    memoryFiles: [
      "shared/collaboration.md",
      "project-telecodex-setup.md",
      "project-telegram-claude-code-channels.md",
      "command_failures.md",
    ],
    starterChecks: [
      "Read shared/collaboration.md and project-telecodex-setup.md first.",
      "Check src/index.ts, src/bot.ts, src/codex-session.ts, and src/startup-health.ts.",
      "Review recent TeleCodex logs and command failures.",
    ],
  },
  {
    subsystem: "nas-arr",
    label: "NAS / arr stack",
    confidence: "high",
    keywords: [
      "qbittorrent",
      "qbit",
      "gluetun",
      "arrstack",
      "radarr",
      "sonarr",
      "prowlarr",
      "seerr",
      "synology",
      "nas",
      "docker",
      "compose",
      "volume1",
    ],
    memoryFiles: [
      "shared/nas.md",
      "shared/qbittorrent-speed-regression-may-2026.md",
      "command_failures.md",
    ],
    starterChecks: [
      "Check live Docker state first.",
      "Verify qBittorrent, Gluetun, forwarded port, and container ids.",
      "Use sudo and the NAS command patterns from memory.",
    ],
  },
  {
    subsystem: "home-assistant",
    label: "Home Assistant",
    confidence: "high",
    keywords: [
      "home assistant",
      "homeassistant",
      "lovelace",
      "automation",
      "entity",
      "ha green",
      "dashboard",
      "yaml",
    ],
    memoryFiles: [
      "shared/home_assistant.md",
      "shared/home_automation.md",
      "shared/ha-dashboard-home-v2-printer.md",
    ],
    starterChecks: [
      "Read shared/home_assistant.md before guessing entity ids.",
      "Check HA logs and the exact YAML or dashboard file.",
      "Use the canonical entity names from memory.",
    ],
  },
  {
    subsystem: "barron",
    label: "Barron website",
    confidence: "high",
    keywords: ["barron", "restoration", "website", "versioned folder", "indow", "contract"],
    memoryFiles: [
      "shared/barron-restorations-website.md",
      "barron-restorations-website.md",
      "barron_restorations.md",
    ],
    starterChecks: [
      "Create a new version folder before editing.",
      "Keep the website copy and contract language unchanged unless required.",
      "Use the current public copy and file layout from memory.",
    ],
  },
  {
    subsystem: "kalshi",
    label: "Kalshi Scout / Node-RED",
    confidence: "high",
    keywords: ["kalshi", "node-red", "node red", "flow", "paper trade", "marketplace scout", "marketscout"],
    memoryFiles: [
      "shared/kalshi-scout-recommendations.md",
      "kalshi-scout.md",
      "project_kalshi_phase9.md",
    ],
    starterChecks: [
      "Read kalshi-scout.md before changing flows.",
      "Inspect the Node-RED function nodes and credentials handling.",
      "Prefer direct verification over guessing flow state.",
    ],
  },
  {
    subsystem: "shell",
    label: "General / shell tooling",
    confidence: "high",
    keywords: ["powershell", "cmd", "shell", "quote", "path", "ssh", "tooling", "windows"],
    memoryFiles: ["command_failures.md", "shared/command_failures.md", "shared/preferences.md"],
    starterChecks: [
      "Check command_failures.md first.",
      "Verify the exact tool path and quoting before running it.",
      "Prefer the smallest reproducible command sequence.",
    ],
  },
  {
    subsystem: "general",
    label: "General maintenance",
    confidence: "low",
    keywords: [],
    memoryFiles: ["shared/collaboration.md", "command_failures.md", "shared/preferences.md"],
    starterChecks: [
      "Check command_failures.md first.",
      "Verify the exact paths and tools before changing anything.",
      "Prefer the smallest reproducible command sequence.",
    ],
  },
];

export function classifyMaintenanceIssue(problem: string): MaintenanceAnalysis {
  const normalized = problem.trim().toLowerCase();

  for (const rule of MAINTENANCE_RULES) {
    const signals = Array.from(new Set(rule.keywords.filter((keyword) => normalized.includes(keyword))));
    if (signals.length > 0) {
      return {
        subsystem: rule.subsystem,
        label: rule.label,
        confidence: rule.confidence,
        signals,
        memoryFiles: [...rule.memoryFiles],
        starterChecks: [...rule.starterChecks],
      };
    }
  }

  const fallback = MAINTENANCE_RULES[MAINTENANCE_RULES.length - 1]!;
  return {
    subsystem: fallback.subsystem,
    label: fallback.label,
    confidence: fallback.confidence,
    signals: [],
    memoryFiles: [...fallback.memoryFiles],
    starterChecks: [...fallback.starterChecks],
  };
}

export function buildMaintenancePrompt(problem: string): string {
  const trimmed = problem.trim();
  const analysis = classifyMaintenanceIssue(trimmed);

  const lines = [
    "You are Daniel's maintenance agent.",
    "",
    "Goal: take a problem description, identify the subsystem, inspect logs or code, implement the smallest safe fix, and verify it.",
    "",
    "Likely subsystem: " + analysis.label + " (" + analysis.confidence + " confidence)",
  ];

  if (analysis.signals.length > 0) {
    lines.push("Signals: " + analysis.signals.join(", "));
  }

  lines.push(
    "",
    "Operating rules:",
    "- Diagnose before editing.",
    "- Check logs or status before touching code.",
    "- Use exact file paths, error strings, ports, and entity ids.",
    "- Keep changes surgical. Do not refactor unrelated code.",
    "- If the target is ambiguous, ask one clarifying question and stop.",
    "- If you need a destructive or risky action, stop and explain why.",
    "",
    "Memory files to consult first:",
  );

  for (const file of analysis.memoryFiles) {
    lines.push("- " + file);
  }

  lines.push("", "Suggested first checks:");
  for (const step of analysis.starterChecks) {
    lines.push("- " + step);
  }

  lines.push("", "Problem:", trimmed || "(no problem text provided)");
  return lines.join("\n");
}