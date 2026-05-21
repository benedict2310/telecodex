import { rm } from "node:fs/promises";

import { vi } from "vitest";

import { createBot, downloadTelegramFile } from "../src/bot.js";
import { createDefaultLaunchProfile } from "../src/codex-launch.js";
import type { CodexPromptInput } from "../src/codex-session.js";
import type { TeleCodexConfig } from "../src/config.js";
import type { SessionRegistry } from "../src/session-registry.js";

const TEST_WORKSPACE = "/tmp/telecodex-test";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (error: unknown) => void;
};

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createConfig(): TeleCodexConfig {
  return {
    telegramBotToken: "123:abc",
    telegramAllowedUserIds: [123],
    telegramAllowedUserIdSet: new Set([123]),
    workspace: TEST_WORKSPACE,
    maxFileSize: 1024,
    codexApiKey: "codex-key",
    codexModel: "o3",
    codexSandboxMode: "workspace-write",
    codexApprovalPolicy: "never",
    launchProfiles: [createDefaultLaunchProfile("workspace-write", "never")],
    defaultLaunchProfileId: "default",
    enableUnsafeLaunchProfiles: false,
    toolVerbosity: "summary",
    showTurnTokenUsage: false,
    enableTelegramLogin: true,
    enableTelegramReactions: false,
  };
}

function createSession(overrides: Partial<Record<string, unknown>> = {}) {
  const info = {
    threadId: "thread-1",
    workspace: TEST_WORKSPACE,
    model: "o3",
    launchProfileId: "default",
    launchProfileLabel: "Default",
    launchProfileBehavior: "workspace-write / never",
    sandboxMode: "workspace-write",
    approvalPolicy: "never",
    unsafeLaunch: false,
  };

  return {
    isProcessing: vi.fn(() => false),
    hasActiveThread: vi.fn(() => true),
    prompt: vi.fn(async (_input: CodexPromptInput, callbacks: any) => {
      callbacks.onTextDelta?.("ok");
      callbacks.onAgentEnd?.();
    }),
    getInfo: vi.fn(() => info),
    newThread: vi.fn(async () => info),
    listWorkspaces: vi.fn(() => [info.workspace]),
    getCurrentWorkspace: vi.fn(() => info.workspace),
    ...overrides,
  };
}

function createRegistry(session: ReturnType<typeof createSession>): SessionRegistry {
  return {
    onRemove: vi.fn(),
    getOrCreate: vi.fn(async () => session),
    get: vi.fn(() => session),
    updateMetadata: vi.fn(),
    hasMetadata: vi.fn(() => false),
  } as unknown as SessionRegistry;
}

function textUpdate(updateId: number, text: string) {
  const commandLength = text.startsWith("/") ? text.split(/\s/, 1)[0]!.length : 0;
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: 100, type: "private" },
      from: { id: 123, is_bot: false, first_name: "Test" },
      text,
      entities: commandLength > 0 ? [{ type: "bot_command", offset: 0, length: commandLength }] : undefined,
    },
  };
}

function photoUpdate(updateId: number, caption?: string) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: 100, type: "private" },
      from: { id: 123, is_bot: false, first_name: "Test" },
      caption,
      photo: [
        {
          file_id: "photo-file",
          file_unique_id: "photo-unique",
          width: 1,
          height: 1,
          file_size: 3,
        },
      ],
    },
  };
}

function documentUpdate(updateId: number, caption?: string) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: 100, type: "private" },
      from: { id: 123, is_bot: false, first_name: "Test" },
      caption,
      document: {
        file_id: "document-file",
        file_unique_id: "document-unique",
        file_name: "notes.txt",
        mime_type: "text/plain",
        file_size: 3,
      },
    },
  };
}

function installBotInfo(bot: ReturnType<typeof createBot>): void {
  (bot as any).botInfo = {
    id: 123,
    is_bot: true,
    first_name: "TeleCodex",
    username: "telecodex_test_bot",
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
  };
}

function stubBasicTelegramApi(bot: ReturnType<typeof createBot>) {
  const sendMessage = vi.fn(async () => ({ message_id: 1 }));
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === "sendMessage") {
      const result = await sendMessage(payload.chat_id, payload.text, {
        parse_mode: payload.parse_mode,
        reply_markup: payload.reply_markup,
        message_thread_id: payload.message_thread_id,
      });
      return { ok: true, result };
    }
    if (method === "sendChatAction") {
      return { ok: true, result: true };
    }
    if (method === "getFile") {
      return { ok: true, result: { file_path: "photos/photo.jpg", file_size: 3 } };
    }
    return await _prev(method, payload);
  });
  bot.api.sendMessage = sendMessage as any;
  bot.api.editMessageText = vi.fn(async () => true) as any;
  bot.api.editMessageReplyMarkup = vi.fn(async () => true) as any;
  bot.api.sendChatAction = vi.fn(async () => true) as any;
  bot.api.getFile = vi.fn(async () => ({
    file_path: "photos/photo.jpg",
    file_size: 3,
  })) as any;
  return { sendMessage };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(TEST_WORKSPACE, { recursive: true, force: true }).catch(() => {});
});

describe("createBot", () => {
  it("awaits a finalize already started by onAgentEnd before completing the handler", async () => {
    const sendStarted = createDeferred();
    const releaseSend = createDeferred();
    const session = createSession({
      prompt: vi.fn(async (_input: CodexPromptInput, callbacks: any) => {
        callbacks.onTextDelta("final text");
        callbacks.onAgentEnd();
      }),
    });
    const bot = createBot(createConfig(), createRegistry(session));
    installBotInfo(bot);

    bot.api.sendMessage = vi.fn(async () => {
      sendStarted.resolve();
      await releaseSend.promise;
      return { message_id: 1 };
    }) as any;
    bot.api.editMessageText = vi.fn(async () => true) as any;
    bot.api.editMessageReplyMarkup = vi.fn(async () => true) as any;
    bot.api.sendChatAction = vi.fn(async () => true) as any;

    let settled = false;
    const handling = bot.handleUpdate(textUpdate(1, "hello")).then(() => {
      settled = true;
    });
    await sendStarted.promise;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(settled).toBe(false);

    releaseSend.resolve();
    await handling;
    expect(settled).toBe(true);
  });

  it("marks photo turns as non-retryable instead of retrying only the caption", async () => {
    const session = createSession();
    const bot = createBot(createConfig(), createRegistry(session));
    installBotInfo(bot);
    const { sendMessage } = stubBasicTelegramApi(bot);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(Buffer.from([1, 2, 3]))),
    );

    await bot.handleUpdate(photoUpdate(1, "caption only"));
    expect(session.prompt).toHaveBeenCalledTimes(1);

    await bot.handleUpdate(textUpdate(2, "/retry"));

    expect(session.prompt).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenLastCalledWith(
      100,
      expect.stringContaining("Cannot retry attachment turns"),
      expect.any(Object),
    );
  });

  it("marks document turns as non-retryable instead of retrying only the caption", async () => {
    const session = createSession();
    const bot = createBot(createConfig(), createRegistry(session));
    installBotInfo(bot);
    const { sendMessage } = stubBasicTelegramApi(bot);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(Buffer.from([1, 2, 3]))),
    );

    await bot.handleUpdate(documentUpdate(1, "caption only"));
    expect(session.prompt).toHaveBeenCalledTimes(1);

    await bot.handleUpdate(textUpdate(2, "/retry"));

    expect(session.prompt).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenLastCalledWith(
      100,
      expect.stringContaining("Cannot retry attachment turns"),
      expect.any(Object),
    );
  });
});

describe("downloadTelegramFile", () => {
  it("aborts streaming downloads once the body exceeds the byte limit", async () => {
    const api = {
      getFile: vi.fn(async () => ({
        file_path: "documents/big.bin",
      })),
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.enqueue(new Uint8Array([5, 6, 7, 8]));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));

    await expect(downloadTelegramFile(api as any, "token", "file-id", 5)).rejects.toThrow(
      "Telegram file too large",
    );
  });
});
