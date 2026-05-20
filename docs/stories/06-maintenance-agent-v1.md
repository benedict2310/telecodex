# Story 06: Maintenance Agent V1

TeleCodex already gives Daniel a long-lived Codex session from Telegram, but the current experience still assumes he will handwrite a normal prompt for every repair task. This story adds a maintenance-oriented command that turns a problem description into a structured triage prompt so Codex can inspect logs, review the relevant code, implement the smallest safe fix, and verify it without Daniel having to restate the workflow every time.

## Architecture Context And Reuse Guidance

This feature should build on the existing Telegram session path rather than inventing a new agent runtime.

- `src/bot.ts` already owns the user-facing command handlers and the prompt dispatch path. Add the maintenance command there and feed it into the existing `handleUserPrompt()` flow.
- `src/codex-session.ts` already handles the Codex SDK thread lifecycle. Do not add a separate execution path just for maintenance work.
- `src/bot-ui.ts` already owns grouped help text. Reuse it so the maintenance command appears with the other operator controls.
- `src/maintenance-agent.ts` should contain the prompt builder and the subsystem classifier so the bot handler stays small.
- `src/session-registry.ts` already persists per-context state. The maintenance command should reuse the active context and should not create its own persistence layer.

## Proposed Changes And Architecture Improvements

- Add a first-class maintenance prompt builder that:
  - identifies the likely subsystem from the issue text
  - lists the relevant memory files to consult first
  - tells Codex to inspect logs or status before editing anything
  - instructs Codex to implement the smallest safe fix and verify it
- Keep the classifier intentionally simple:
  - TeleCodex / Claude Channels
  - NAS / arr stack
  - Home Assistant
  - Barron website
  - Kalshi Scout / Node-RED
  - general shell/tooling
- Add a `/repair` command with `/maintenance` as an alias.
- Make the command one-shot:
  - Daniel provides a problem description once
  - TeleCodex wraps it in the maintenance prompt
  - the resulting Codex turn owns the repair workflow end-to-end
- Keep the current launch profile and session state unchanged. The command only changes the prompt content.
- Preserve `/retry` behavior by caching the wrapped maintenance prompt as the last prompt for the context.

## File Touch List

- `src/maintenance-agent.ts`: new pure helper module for subsystem classification and prompt construction.
- `src/bot.ts`: add the new command handler and route the wrapped prompt through the existing Codex session flow.
- `src/bot-ui.ts`: add the command to `/help`.
- `test/maintenance-agent.test.ts`: unit tests for the classifier and prompt builder.
- `test/bot-ui.test.ts`: update help coverage and command counts.
- `README.md`: document the new maintenance command and its usage.
- `docs/stories/06-maintenance-agent-v1.md`: this story.

## Tests And Validation

- Add a unit test for each major subsystem classification.
- Verify the prompt builder includes:
  - the likely subsystem
  - the selected memory files
  - the problem text
- Update the help tests to count the extra command.
- Run `npm test` and `npm run build` once the repository has a usable Node toolchain on PATH.

## Acceptance Criteria

- Daniel can type `/repair <problem>` or `/maintenance <problem>` in Telegram and get a maintenance-focused Codex turn without having to handcraft the triage workflow.
- The maintenance prompt tells Codex to inspect logs, review code, fix the root cause, and verify the result.
- The command is one-shot and uses the existing session lifecycle.
- The helper module classifies common local-stack failures into the right subsystem.
- `/help` and the README both mention the new command.