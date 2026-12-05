import { afterEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { applyAgentEvent, useAgent } from "./agent";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../lib/workspace-ipc", () => ({
  hasTauri: () => true,
  ensureWorkspaceFeeds: vi.fn(),
  stripMarkdownForSpeech: vi.fn(),
  workspaceIpc: {},
}));

afterEach(() => {
  vi.unstubAllGlobals();
  useAgent.setState({ items: [], activeTurn: null, phase: null, flash: null });
});

test("an early provider error shows one user bubble and leaves the turn finished", async () => {
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { turnId, text } = args as { turnId: string; text: string };
    applyAgentEvent({ type: "turnStarted", turnId, conversationId: "chat", userText: text, voice: false });
    applyAgentEvent({ type: "turnFinished", turnId, status: "failed", error: "HTTP 400" });
    return { turnId, conversationId: "chat" };
  });
  await useAgent.getState().send("Hello", ["attachment"]);
  expect(useAgent.getState().items).toEqual([
    expect.objectContaining({ kind: "user", text: "Hello", attachments: ["attachment"] }),
    expect.objectContaining({ kind: "notice", tone: "error", text: "HTTP 400" }),
  ]);
  expect(useAgent.getState().activeTurn).toBeNull();
});
