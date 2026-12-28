import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PracticePage } from "@/pages/PracticePage";
import { SessionReview } from "@/components/interview/SessionReview";
import { useHistoryStore } from "@/stores/history";
import { useSettingsStore } from "@/stores/settings";
import { readCheckpoint, clearCheckpoint } from "@/lib/checkpoint";

const button = (name: string) => screen.getByRole("button", { name });
const answer = () => screen.getByRole("textbox", { name: "Ваш ответ" });
const wire = vi.fn<typeof fetch>();
const body = (n: number) => JSON.parse(String(wire.mock.calls[n][1]?.body));
const result = (question: string) => Response.json({
  question, feedback: "Explain the data flow", example: "Example of an index",
  strengths: ["Good definition"], weaknesses: ["Name a limitation"], improvements: ["Read a query plan"],
});

beforeEach(async () => {
  wire.mockReset();
  vi.stubGlobal("crypto", (await vi.importActual<{ webcrypto: Crypto }>("node:crypto")).webcrypto);
  vi.stubGlobal("fetch", wire);
  vi.stubGlobal("__APP_VERSION__", "test");
  useSettingsStore.setState({
    apiKey: "test", appLanguage: "ru", primaryLanguage: "ru-RU", recoveryEnabled: true,
    interviewContext: "PostgreSQL", contextFiles: [
      { id: "doc", name: "cv.txt", content: "sensitive document", size: 40, mimeType: "text/plain", addedAt: 1 },
    ],
  });
  useHistoryStore.setState({ sessions: [] });
});
afterEach(() => {
  clearCheckpoint("practice");
  vi.unstubAllGlobals();
});

describe("practice and debrief", () => {
  it("retries the same answer after a disconnect and saves feedback, a skipped question and a plan", async () => {
    wire.mockResolvedValueOnce(result("Question one?")).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(result("Question two?")).mockResolvedValueOnce(result("Question three?"))
      .mockResolvedValueOnce(result(""));
    render(<PracticePage />);
    fireEvent.click(button("3"));
    await waitFor(() => expect(button("Начать тренировку")).toBeEnabled());
    fireEvent.click(button("Начать тренировку"));
    expect(await screen.findByText("Question one?")).toBeVisible();
    expect(body(0)).toMatchObject({ task: "NEXT", language: "ru-RU", turns: [] });
    expect(body(0).context).toContain("PostgreSQL");
    expect(body(0).context).not.toContain("sensitive document");
    fireEvent.change(answer(), { target: { value: "My answer" } });
    fireEvent.click(button("Ответить"));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(answer()).toHaveValue("My answer");
    fireEvent.click(button("Ответить"));
    expect(await screen.findByText("Question two?")).toBeVisible();
    expect(body(1)).toEqual(body(2));
    expect(screen.getByText("Explain the data flow")).toBeVisible();
    fireEvent.click(button("Пропустить"));
    expect(await screen.findByText("Question three?")).toBeVisible();
    expect(body(3).turns).toEqual([
      { question: "Question one?", answer: "My answer" }, { question: "Question two?", answer: "" },
    ]);
    fireEvent.change(answer(), { target: { value: "Last answer" } });
    fireEvent.click(button("Получить разбор"));
    expect(await screen.findByText("Read a query plan")).toBeVisible();
    expect(body(4).task).toEqual("REVIEW");
    const saved = useHistoryStore.getState().sessions;
    expect(saved).toHaveLength(1);
    expect(saved[0].finalReport).toMatchObject({ missedQuestions: ["Question two?"], source: "practice" });
    expect(saved[0].practiceTurns?.at(-1)).toMatchObject({ answer: "Last answer", feedback: "Explain the data flow" });
    expect(await readCheckpoint("practice", "test")).toBeNull();
  });

  it("restores text across navigation without sending any request", async () => {
    wire.mockResolvedValueOnce(result("Where did we stop?"));
    const first = render(<PracticePage />);
    await waitFor(() => expect(button("Начать тренировку")).toBeEnabled());
    fireEvent.click(button("Начать тренировку"));
    await screen.findByText("Where did we stop?");
    fireEvent.change(answer(), { target: { value: "Unfinished draft" } });
    first.unmount();
    await waitFor(async () => expect(await readCheckpoint("practice", "test")).toMatchObject({ answer: "Unfinished draft" }));
    render(<PracticePage />);
    fireEvent.click(await screen.findByRole("button", { name: "Продолжить" }));
    expect(answer()).toHaveValue("Unfinished draft");
    expect(wire).toHaveBeenCalledTimes(1);
    fireEvent.click(button("Прервать"));
    fireEvent.click(button("Удалить"));
    expect(await readCheckpoint("practice", "test")).toBeNull();
  });

  it("submits only reviewed questions on explicit opt-in and preserves the original session", async () => {
    const record = {
      id: "current", startedAt: Date.now(), endedAt: Date.now(), provider: "custom" as const, model: "test",
      interviewContext: "private CV", pendingQuestions: ["One?", "One?"],
      metrics: { durationMs: 0, interviewerSpeechRatio: 0, userSpeechRatio: 0,
        llmRequestCount: 1, avgFirstTokenLatencyMs: 1, avgTotalLatencyMs: 2 },
      aiResponses: [{ id: "q", timestamp: Date.now(), text: "private suggestion", question: "Two?", isStreaming: false }],
    };
    wire.mockResolvedValueOnce(result(""));
    useHistoryStore.getState().addSession(record);
    render(<SessionReview session={record} />);
    fireEvent.click(screen.getByText("Разобрать вопросы с ИИ"));
    expect(wire).not.toHaveBeenCalled();
    fireEvent.click(button("Отправить вопросы и получить упражнения"));
    await waitFor(() => expect(useHistoryStore.getState().sessions[0].finalReport?.source).toBe("debrief"));
    expect(body(0)).toEqual({ task: "DEBRIEF", context: "", language: "ru-RU", turns: [
      { question: "One?", answer: "" }, { question: "Two?", answer: "" },
    ] });
    expect(useHistoryStore.getState().sessions[0].aiResponses).toEqual(record.aiResponses);
  });
});
