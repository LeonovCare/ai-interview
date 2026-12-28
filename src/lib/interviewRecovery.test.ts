import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCheckpoint, readCheckpoint, saveCheckpoint } from "@/lib/checkpoint";
import { interviewDraft, readInterviewDraft } from "@/lib/interviewRecovery";
import { useSessionStore } from "@/stores/session";
import { useSettingsStore } from "@/stores/settings";
import { useUsageStore } from "@/stores/usage";

const current = useSessionStore.getState;
const license = "test-license";

describe("interview recovery", () => {
  beforeEach(async () => {
    vi.stubGlobal("crypto", (await vi.importActual<{ webcrypto: Crypto }>("node:crypto")).webcrypto);
    vi.useFakeTimers({ toFake: ["Date"] });
    current().startSession();
  });
  afterEach(() => {
    clearCheckpoint("practice");
    clearCheckpoint("interview");
    current().endSession();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("resumes the interrupted question without replay, charge, marker, preview or idle time", async () => {
    const id = current().sessionId;
    const used = useUsageStore.getState().interviewsUsedThisMonth();
    const t = Date.now();
    current().addMessage({ id: "q", text: "План запроса?", timestamp: t, isFinal: true, source: "interviewer" });
    current().addMessage({ id: "m", text: "unrelated-status", timestamp: t, isFinal: true, source: "ai_marker" });
    current().noteSnipUsed();
    current().noteUploadUsed();
    current().noteAudioHintUsed();
    current().setLlmResponse({ id: "one", timestamp: t, text: "", isStreaming: true });
    current().finishLlmResponse(450, { id: "one", text: "completed", question: "first" });
    current().setLlmResponse({ id: "two", timestamp: t, text: "", isStreaming: true, question: "Why not?" });
    current().appendLlmText("two", "unconfirmed text", 50);
    vi.setSystemTime(t + 10_000);
    const draft = interviewDraft(current(), "", "sql");
    expect(JSON.stringify(draft)).not.toMatch(/unrelated-status|unconfirmed text/);
    expect(await saveCheckpoint("interview", license, draft)).toBe(true);
    const raw = localStorage.getItem("ai-interview.recovery.v1");
    expect(raw).toBeTruthy();
    expect(raw).not.toMatch(/test-license|completed|Why not|План/);
    current().endSession();

    vi.setSystemTime(t + 70_000);
    expect(await readInterviewDraft("other-license")).toBeNull();
    const saved = (await readInterviewDraft(license))!;
    current().startSession({ resume: saved, mode: "safe" });
    vi.setSystemTime(t + 72_000);
    current().tick();
    expect(current()).toMatchObject({
      sessionId: id, mode: "safe", elapsedMs: 12_000, llmRequestCount: 2, isLlmLoading: false,
      snipsUsed: 1, uploadsUsed: 1, audioHintsUsed: 1, recovered: { draft: "Why not?", answerMode: "sql" },
      lastLlmResponse: { text: "completed" }, contextBuffer: [{ id: "q" }],
    });
    expect(useUsageStore.getState().interviewsUsedThisMonth()).toBe(used);
  });

  it("never revives drafts on a late save and clears both slots on opt out", async () => {
    const pending = saveCheckpoint("interview", license, { draft: "stale" });
    clearCheckpoint("interview");
    await pending;
    expect(await readCheckpoint("interview", license)).toBeNull();
    await Promise.all([
      saveCheckpoint("practice", license, { draft: "a" }),
      saveCheckpoint("practice", license, { draft: "b" }),
      saveCheckpoint("interview", license, { draft: "c" }),
    ]);
    expect(await readCheckpoint("practice", license)).toEqual({ draft: "b" });
    useSettingsStore.getState().setRecoveryEnabled(false);
    expect(await readCheckpoint("practice", license)).toBeNull();
    expect(await readCheckpoint("interview", license)).toBeNull();
    useSettingsStore.getState().setRecoveryEnabled(true);
  });

  it("reads the most recent pending save immediately after switching views", async () => {
    void saveCheckpoint("practice", license, { draft: "first keystroke" });
    void saveCheckpoint("practice", license, { draft: "last keystroke" });
    expect(await readCheckpoint("practice", license)).toEqual({ draft: "last keystroke" });
  });

  it("expires, rejects broken storage, and never falls back to plaintext", async () => {
    const slot = "ai-interview.practice.v1";
    await saveCheckpoint("practice", license, { draft: "private" });
    vi.setSystemTime(Date.now() + 86_400_001);
    expect(await readCheckpoint("practice", license)).toBeNull();
    expect(localStorage.getItem(slot)).toBeNull();
    localStorage.setItem(slot, "{");
    expect(await readCheckpoint("practice", license)).toBeNull();
    vi.stubGlobal("crypto", {});
    expect(await saveCheckpoint("practice", license, { draft: "private" })).toBe(false);
    expect(localStorage.getItem(slot)).not.toContain("private");
  });
});
