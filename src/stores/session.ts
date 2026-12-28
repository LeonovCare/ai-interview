import { create } from "zustand";
import type { InterviewDraft } from "@/lib/interviewRecovery";
import type { ChatMessage, LlmResponse } from "@/lib/types";
import { useUsageStore } from "@/stores/usage";

interface SessionState {
  isActive: boolean;
  sessionId: string | null;
  pausedMs: number;
  recovered: Pick<InterviewDraft, "draft" | "answerMode"> | null;
  mode: "live" | "safe";
  safeModeReason: string | null;
  startedAt: number | null;
  elapsedMs: number;
  messages: ChatMessage[];
  contextBuffer: ChatMessage[];
  lastLlmResponse: LlmResponse | null;
  llmResponses: LlmResponse[];
  llmRequestCount: number;
  llmLatencies: { firstToken: number; total: number }[];
  interviewerChars: number;
  userChars: number;
  isLlmLoading: boolean;
  // Использовано за текущий собес — под клиентские лимиты тарифа (plans.ts).
  snipsUsed: number;
  uploadsUsed: number;
  audioHintsUsed: number;

  startSession: (options?: { mode?: "live" | "safe"; safeModeReason?: string | null; resume?: InterviewDraft }) => void;
  setSafeMode: (reason: string) => void;
  setLiveMode: () => void;
  endSession: () => void;
  tick: () => void;
  addMessage: (msg: ChatMessage, queue?: boolean) => void;
  updateMessage: (id: string, updates: Partial<ChatMessage>) => void;
  setLlmResponse: (resp: LlmResponse) => void;
  appendLlmText: (id: string, text: string, elapsedMs: number) => void;
  finishLlmResponse: (totalLatencyMs: number, result?: Pick<LlmResponse, "id" | "text" | "question" | "answerMode" | "parentId">) => void;
  acknowledgeMessages: (sent: ChatMessage[]) => void;
  setLlmLoading: (v: boolean) => void;
  trimMessages: (limitBytes: number) => void;
  noteSnipUsed: () => void;
  noteUploadUsed: () => void;
  noteAudioHintUsed: () => void;
}

const MESSAGE_OVERHEAD_BYTES = 256;

function estimateMessageBytes(msg: ChatMessage): number {
  return new TextEncoder().encode(msg.text).length + MESSAGE_OVERHEAD_BYTES;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  isActive: false,
  sessionId: null,
  pausedMs: 0,
  recovered: null,
  mode: "live",
  safeModeReason: null,
  startedAt: null,
  elapsedMs: 0,
  messages: [],
  contextBuffer: [],
  lastLlmResponse: null,
  llmResponses: [],
  llmRequestCount: 0,
  llmLatencies: [],
  interviewerChars: 0,
  userChars: 0,
  isLlmLoading: false,
  snipsUsed: 0,
  uploadsUsed: 0,
  audioHintsUsed: 0,

  startSession: (options) => {
    const saved = options?.resume;
    const now = Date.now();
    // Resuming never consumes a second interview or resets any per-session limits.
    if (!saved) useUsageStore.getState().noteInterviewStarted();
    set({
      isActive: true,
      sessionId: saved?.id ?? crypto.randomUUID(),
      recovered: saved ? { draft: saved.draft, answerMode: saved.answerMode } : null,
      pausedMs: saved ? Math.max(0, now - saved.startedAt - saved.elapsedMs) : 0,
      mode: options?.mode ?? saved?.mode ?? "live",
      safeModeReason: options?.safeModeReason ?? null,
      startedAt: saved?.startedAt ?? now,
      elapsedMs: saved?.elapsedMs ?? 0,
      messages: saved?.messages ?? [],
      contextBuffer: saved?.contextBuffer ?? [],
      lastLlmResponse: saved?.llmResponses.at(-1) ?? null,
      llmResponses: saved?.llmResponses ?? [],
      llmRequestCount: saved?.llmRequestCount ?? 0,
      llmLatencies: saved?.llmLatencies ?? [],
      interviewerChars: saved?.interviewerChars ?? 0,
      userChars: saved?.userChars ?? 0,
      isLlmLoading: false,
      snipsUsed: saved?.snipsUsed ?? 0,
      uploadsUsed: saved?.uploadsUsed ?? 0,
      audioHintsUsed: saved?.audioHintsUsed ?? 0,
    });
  },

  setSafeMode: (reason) =>
    set({
      mode: "safe",
      safeModeReason: reason,
    }),

  setLiveMode: () =>
    set({
      mode: "live",
      safeModeReason: null,
    }),

  endSession: () =>
    set({
      isActive: false,
      sessionId: null,
      pausedMs: 0,
      recovered: null,
      mode: "live",
      safeModeReason: null,
      startedAt: null,
      elapsedMs: 0,
      messages: [],
      contextBuffer: [],
      lastLlmResponse: null,
      llmResponses: [],
      llmRequestCount: 0,
      llmLatencies: [],
      interviewerChars: 0,
      userChars: 0,
      isLlmLoading: false,
      snipsUsed: 0,
      uploadsUsed: 0,
      audioHintsUsed: 0,
    }),

  tick: () => {
    const { startedAt, pausedMs } = get();
    if (startedAt) set({ elapsedMs: Math.max(0, Date.now() - startedAt - pausedMs) });
  },

  addMessage: (msg, queue = true) =>
    set((s) => ({
      messages: [...s.messages, msg],
      contextBuffer: queue && msg.source !== "ai_marker" ? [...s.contextBuffer, msg] : s.contextBuffer,
      interviewerChars:
        s.interviewerChars +
        (msg.source === "interviewer" ? msg.text.length : 0),
      userChars:
        s.userChars + (msg.source === "user" ? msg.text.length : 0),
    })),

  updateMessage: (id, updates) =>
    set((s) => {
      const existingMessage = s.messages.find((m) => m.id === id) ?? null;
      const nextSource = updates.source ?? existingMessage?.source;
      const nextText = updates.text ?? existingMessage?.text ?? "";

      let interviewerChars = s.interviewerChars;
      let userChars = s.userChars;

      if (existingMessage?.source === "interviewer") {
        interviewerChars -= existingMessage.text.length;
      }
      if (existingMessage?.source === "user") {
        userChars -= existingMessage.text.length;
      }

      if (nextSource === "interviewer") {
        interviewerChars += nextText.length;
      }
      if (nextSource === "user") {
        userChars += nextText.length;
      }

      return {
        messages: s.messages.map((m) =>
          m.id === id ? { ...m, ...updates } : m,
        ),
        contextBuffer: s.contextBuffer.map((m) =>
          m.id === id ? { ...m, ...updates } : m,
        ),
        interviewerChars: Math.max(0, interviewerChars),
        userChars: Math.max(0, userChars),
      };
    }),

  setLlmResponse: (resp) =>
    set((s) => ({
      lastLlmResponse: resp,
      llmResponses: [...s.llmResponses, resp],
      isLlmLoading: true,
      llmRequestCount: s.llmRequestCount + 1,
    })),

  appendLlmText: (id, text, elapsedMs) =>
    set((s) => {
      const current = s.lastLlmResponse;
      if (!text || current?.id !== id || !current.isStreaming) return s;
      return {
        lastLlmResponse: {
          ...current,
          text: (current.text + text).slice(0, 12_000),
          firstTokenLatencyMs: current.firstTokenLatencyMs ?? elapsedMs,
        },
      };
    }),

  finishLlmResponse: (totalLatencyMs, result) =>
    set((s) => {
      const current = s.lastLlmResponse;
      if (!current?.isStreaming || (result && current.id !== result.id)) return s;
      if (result && !result.text) {
        const completed = s.llmResponses.filter((item) => item.id !== result.id);
        return {
          isLlmLoading: false,
          lastLlmResponse: completed.at(-1) ?? null,
          llmResponses: completed,
        };
      }

      // Previews stay out of history until the final response arrives.
      const finished = {
        ...current,
        ...result,
        text: result?.text ?? current.text,
        firstTokenLatencyMs: current.firstTokenLatencyMs ?? totalLatencyMs,
        totalLatencyMs,
        isStreaming: false,
      };
      return {
        lastLlmResponse: finished,
        llmResponses: s.llmResponses.map((item) => item.id === finished.id ? finished : item),
        isLlmLoading: false,
        llmLatencies: [
          ...s.llmLatencies,
          { firstToken: finished.firstTokenLatencyMs, total: totalLatencyMs },
        ],
      };
    }),

  acknowledgeMessages: (sent) => set((s) => {
    // A partial may have been corrected in place while the request was pending.
    const submitted = new Map(sent.map((message) => [message.id, message.text]));
    return { contextBuffer: s.contextBuffer.filter((item) => submitted.get(item.id) !== item.text) };
  }),

  setLlmLoading: (v) => set({ isLlmLoading: v }),

  noteSnipUsed: () => set((s) => ({ snipsUsed: s.snipsUsed + 1 })),

  noteUploadUsed: () => set((s) => ({ uploadsUsed: s.uploadsUsed + 1 })),

  noteAudioHintUsed: () => set((s) => ({ audioHintsUsed: s.audioHintsUsed + 1 })),

  trimMessages: (limitBytes) =>
    set((s) => {
      let totalBytes = s.messages.reduce(
        (acc, m) => acc + estimateMessageBytes(m),
        0,
      );
      if (totalBytes <= limitBytes) return s;

      const target = limitBytes * 0.9;
      const msgs = [...s.messages];
      const removedIds = new Set<string>();
      while (msgs.length > 0 && totalBytes > target) {
        const removed = msgs.shift()!;
        totalBytes -= estimateMessageBytes(removed);
        removedIds.add(removed.id);
      }
      return {
        messages: msgs,
        contextBuffer: s.contextBuffer.filter((message) => !removedIds.has(message.id)),
      };
    }),
}));
