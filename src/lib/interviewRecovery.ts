import type { AnswerMode, ChatMessage, LlmResponse } from "@/lib/types";
import { readCheckpoint } from "@/lib/checkpoint";

type Counters = {
  llmRequestCount: number;
  interviewerChars: number;
  userChars: number;
  snipsUsed: number;
  uploadsUsed: number;
  audioHintsUsed: number;
};

interface Progress extends Counters {
  messages: ChatMessage[];
  contextBuffer: ChatMessage[];
  llmResponses: LlmResponse[];
  llmLatencies: { firstToken: number; total: number }[];
}

export interface InterviewDraft extends Progress {
  id: string;
  startedAt: number;
  elapsedMs: number;
  mode: "safe" | "live";
  draft: string;
  answerMode: AnswerMode;
}

/** Only committed text and pending user input. Never serialize the full store. */
export function interviewDraft(
  state: Progress & {
    sessionId: string | null;
    startedAt: number | null;
    mode: "safe" | "live";
    pausedMs: number;
  },
  input: string,
  answerMode: AnswerMode,
): InterviewDraft | null {
  if (state.startedAt == null || !state.sessionId) return null;
  const messages = state.messages.filter((message) => message.source !== "ai_marker").slice(-120);
  const llmResponses = state.llmResponses.filter((item) => !item.isStreaming && item.text).slice(-30);
  const latest = state.llmResponses.at(-1);
  const draft = input || (latest?.isStreaming ? latest.question ?? "" : "");
  if (!messages.length && !draft.trim() && !llmResponses.length && !state.llmRequestCount) return null;
  return {
    id: state.sessionId, startedAt: state.startedAt, mode: state.mode,
    elapsedMs: Math.max(0, Date.now() - state.startedAt - state.pausedMs),
    messages, draft, answerMode, llmResponses, contextBuffer: state.contextBuffer.slice(-120),
    llmLatencies: state.llmLatencies.slice(-120), llmRequestCount: state.llmRequestCount,
    interviewerChars: state.interviewerChars, userChars: state.userChars,
    snipsUsed: state.snipsUsed, uploadsUsed: state.uploadsUsed, audioHintsUsed: state.audioHintsUsed,
  };
}

export async function readInterviewDraft(key: string): Promise<InterviewDraft | null> {
  const draft = await readCheckpoint<InterviewDraft>("interview", key);
  if (!draft?.id || !Number.isFinite(draft.startedAt) || !Number.isFinite(draft.elapsedMs) ||
    !Array.isArray(draft.messages) || !Array.isArray(draft.llmResponses) ||
    !Array.isArray(draft.contextBuffer) || !Array.isArray(draft.llmLatencies) ||
    typeof draft.draft !== "string") return null;
  return draft;
}
