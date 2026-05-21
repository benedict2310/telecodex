import { describe, expect, it } from "vitest";

import { buildCodexEnv } from "../src/codex-env.js";

describe("buildCodexEnv", () => {
  it("passes required runtime env without leaking unrelated secrets", () => {
    const previous = {
      CODEX_API_KEY: process.env.CODEX_API_KEY,
      HOME: process.env.HOME,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      PATH: process.env.PATH,
      SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    };

    try {
      process.env.CODEX_API_KEY = "ambient-codex-key";
      process.env.HOME = "/home/tester";
      process.env.OPENAI_API_KEY = "openai-key";
      process.env.PATH = "/usr/bin:/bin";
      process.env.SSH_AUTH_SOCK = "/tmp/agent.sock";
      process.env.TELEGRAM_BOT_TOKEN = "telegram-token";

      const env = buildCodexEnv("explicit-codex-key");

      expect(env).toEqual(expect.objectContaining({
        CODEX_API_KEY: "explicit-codex-key",
        HOME: "/home/tester",
        PATH: "/usr/bin:/bin",
      }));
      expect(env).not.toHaveProperty("OPENAI_API_KEY");
      expect(env).not.toHaveProperty("SSH_AUTH_SOCK");
      expect(env).not.toHaveProperty("TELEGRAM_BOT_TOKEN");
    } finally {
      restoreEnv(previous);
    }
  });

  it("does not copy an ambient CODEX_API_KEY unless explicitly provided", () => {
    const previous = { CODEX_API_KEY: process.env.CODEX_API_KEY };

    try {
      process.env.CODEX_API_KEY = "ambient-codex-key";

      expect(buildCodexEnv()).not.toHaveProperty("CODEX_API_KEY");
    } finally {
      restoreEnv(previous);
    }
  });
});

function restoreEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}
