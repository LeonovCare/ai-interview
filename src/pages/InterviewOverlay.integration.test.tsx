import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewOverlay } from "@/pages/InterviewOverlay";
import { useSessionStore } from "@/stores/session";
import { useHistoryStore } from "@/stores/history";
import { useSettingsStore } from "@/stores/settings";
import { useLicenseStore } from "@/stores/license";
import { requestProxyHint, submitAiFeedback } from "@/lib/proxy";
import { ocrImage, probeAudioDevices } from "@/lib/tauri";

const capture = vi.hoisted(() => ({ empty: false, quiet: false, count: 0 }));
vi.mock("@/lib/imageCrop", () => ({ blobToBase64Png: async () => "iVBORw==" }));
vi.mock("@/hooks/useGlobalShortcuts", () => ({ useGlobalShortcuts: vi.fn() }));
vi.mock("@/lib/diagnostics", () => ({ logInfo: vi.fn(), logWarn: vi.fn(), logError: vi.fn() }));
vi.mock("@/lib/proxy", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/proxy")>(),
  requestProxyHint: vi.fn(),
  submitAiFeedback: vi.fn(),
}));
vi.mock("@/lib/tauri", () => {
  const track = { available: true, rms: 150, peak_abs: 800, wav_base64: "AA==", detail: "ok" };
  return {
    isTauri: () => true,
    readAppState: async () => null,
    writeAppState: async () => {},
    stopServerSttLiveCapture: async () => {},
    getDeviceIdentity: async () => ({ name: "Test", fingerprint: "test" }),
    captureServerSttChunk: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      capture.count++;
      const empty = { ...track, available: false, rms: 0, peak_abs: 0, wav_base64: null };
      return {
        microphone: capture.empty || capture.quiet ? empty : track,
        system_audio: capture.empty ? empty : track,
      };
    },
    captureScreenPngBase64: async () => "AA==",
    ocrImage: vi.fn(async () => "example code"),
    probeAudioDevices: vi.fn(async () => ({})),
  };
});

class TestSocket {
  static OPEN = 1;
  static current: TestSocket;
  readyState = TestSocket.OPEN;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send = vi.fn();

  constructor() {
    TestSocket.current = this;
    queueMicrotask(() => this.emit({ type: "ready", streamId: "stream" }));
  }

  emit(payload: object) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

const session = useSessionStore.getState;
const voiceButton = () => screen.getByRole("button", { name: "Голосовой вопрос" });
const tailButton = () => screen.getByRole("button", { name: "Отправить последние секунды" });
const question = () => screen.getByRole("textbox", { name: "Вопрос" });
const action = (name: string) => screen.getByRole("button", { name });

async function ask(text: string, output: string) {
  vi.mocked(requestProxyHint).mockResolvedValueOnce({
    hintId: crypto.randomUUID(), taskType: "TEXT", question: text, output,
  });
  fireEvent.change(question(), { target: { value: text } });
  fireEvent.keyDown(question(), { key: "Enter" });
  expect(await screen.findByText(output)).toBeVisible();
  return vi.mocked(requestProxyHint).mock.calls.at(-1)![0];
}

describe("interview hint lifecycle", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    Object.assign(capture, { empty: false, quiet: false, count: 0 });
    vi.stubGlobal("WebSocket", TestSocket);
    vi.stubGlobal("__APP_VERSION__", "test");
    Element.prototype.scrollIntoView = vi.fn();
    useSettingsStore.setState({
      apiKey: "test", appLanguage: "ru", primaryLanguage: "ru-RU", audioHintWindowSeconds: 10,
      interviewContext: "", contextFiles: [], imageHandlingMode: "ocr_text", finalReport: true, smartFollowUps: true,
    });
    useLicenseStore.setState({ authStatus: "active" });
    session().startSession();
    render(<InterviewOverlay />);
    await waitFor(() => expect(voiceButton()).toBeEnabled(), { timeout: 4000 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([true, false])("honors automatic review = %s and excludes unsent input on close", async (enabled) => {
    act(() => { useSettingsStore.setState({ finalReport: enabled }); });
    const id = session().sessionId;
    await ask("What is a heap?", "A complete binary tree");
    act(() => {
      session().addMessage({
        id: "missed", timestamp: Date.now(), isFinal: true, source: "interviewer", text: "Why O(log n)?",
      });
    });
    fireEvent.change(question(), { target: { value: "private unsent draft" } });
    fireEvent.click(screen.getByTitle(/Завершить интервью/));
    await waitFor(() => expect(useHistoryStore.getState().sessions[0]?.id).toBe(id));
    const record = useHistoryStore.getState().sessions[0];
    expect(JSON.stringify(record)).not.toContain("private unsent draft");
    expect(record.pendingQuestions).toEqual(["Why O(log n)?"]);
    if (enabled) {
      expect(record.finalReport).toMatchObject({ source: "local", missedQuestions: ["Why O(log n)?"] });
      expect(record.finalReport?.improvements[0]).toContain("Why O(log n)?");
      expect(record.finalReport?.overallScore).toBeUndefined();
    } else expect(record.finalReport).toBeUndefined();
  });

  it("keeps a pending voice answer separate from chunk errors, hotkeys and late replies", async () => {
    fireEvent.change(question(), { target: { value: "next question" } });
    fireEvent.click(tailButton());
    const socket = TestSocket.current;
    expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"seconds":10'));
    act(() => socket.emit({ type: "error", code: "LIVE_STT_BAD_CHUNK", message: "chunk error" }));
    fireEvent.keyDown(window, { key: "F8" });
    expect(requestProxyHint).not.toHaveBeenCalled();
    expect(voiceButton()).toBeDisabled();
    expect(session().audioHintsUsed).toBe(1);

    act(() => socket.emit({ type: "hint", hintId: "1", output: "voice answer" }));
    expect(screen.getByText("voice answer")).toBeVisible();
    expect(session().llmLatencies[0].total).toBeGreaterThan(0);
    expect(question()).toHaveValue("next question");

    vi.mocked(requestProxyHint).mockResolvedValueOnce({
      hintId: "2", taskType: "TEXT", question: "next question", output: "text answer",
    });
    fireEvent.keyDown(question(), { key: "Enter" });
    expect(voiceButton()).toBeDisabled();
    act(() => socket.emit({ type: "hint", output: "stale voice answer" }));
    expect(await screen.findByText("text answer")).toBeVisible();
    expect(session().llmResponses.map((item) => item.text)).toEqual(["voice answer", "text answer"]);
  });

  it("cancels recording and cropping without consuming quota, the draft or the last answer", async () => {
    fireEvent.click(voiceButton());
    fireEvent.click(screen.getByRole("button", { name: "Отменить запись" }));
    expect(session().audioHintsUsed).toBe(0);
    fireEvent.click(tailButton());
    act(() => TestSocket.current.emit({ type: "hint", output: "previous answer" }));
    fireEvent.change(question(), { target: { value: "draft" } });
    fireEvent.keyDown(window, { key: "F9" });
    fireEvent.click(await screen.findByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(session().isLlmLoading).toBe(false));
    expect(question()).toHaveValue("draft");
    expect(screen.getByText("previous answer")).toBeVisible();
    expect(session().snipsUsed).toBe(0);
    expect(session().llmRequestCount).toBe(1);
  });

  it("sends the final audio chunk before asking for a recorded hint", async () => {
    const socket = TestSocket.current;
    fireEvent.click(voiceButton());
    socket.send.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Остановить и отправить вопрос" }));
    expect(session().audioHintsUsed).toBe(0);
    expect(session().llmRequestCount).toBe(0);
    await waitFor(() => expect(session().audioHintsUsed).toBe(1));
    expect(session().llmRequestCount).toBe(1);
    const types = socket.send.mock.calls.map(([raw]) => JSON.parse(raw).type);
    expect(types.slice(0, 2)).toEqual(["chunk", "hint.audio"]);
    act(() => socket.emit({ type: "hint", output: "recorded answer" }));
    expect(screen.getByText("recorded answer")).toBeVisible();
  });

  it("keeps the devices stable while recording and sends buffered audio even if the last chunk is empty", async () => {
    capture.quiet = true;
    fireEvent.click(voiceButton());
    const first = capture.count;
    await waitFor(() => expect(capture.count).toBeGreaterThan(first + 5));
    expect(probeAudioDevices).not.toHaveBeenCalled();
    capture.empty = true;
    const socket = TestSocket.current;
    socket.send.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Остановить и отправить вопрос" }));
    await waitFor(() => expect(session().audioHintsUsed).toBe(1));
    expect(socket.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"hint.audio"'));
    act(() => socket.emit({ type: "hint", output: "buffered answer" }));
    expect(session().isLlmLoading).toBe(false);
  });

  it("releases an entirely empty recording without submitting older audio", async () => {
    capture.empty = true;
    fireEvent.click(voiceButton());
    fireEvent.click(screen.getByRole("button", { name: "Остановить и отправить вопрос" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Запись пуста");
    expect(session().isLlmLoading).toBe(false);
    expect(session().audioHintsUsed).toBe(0);
    expect(session().llmRequestCount).toBe(0);
  });

  it("discards a queued recording when the connection closes before the last chunk", () => {
    fireEvent.click(tailButton());
    act(() => TestSocket.current.emit({ type: "hint", output: "previous answer" }));
    fireEvent.click(voiceButton());
    fireEvent.click(screen.getByRole("button", { name: "Остановить и отправить вопрос" }));
    act(() => TestSocket.current.close());
    expect(session().isLlmLoading).toBe(false);
    expect(session().audioHintsUsed).toBe(1);
    expect(session().llmRequestCount).toBe(1);
    expect(session().llmResponses).toHaveLength(1);
    expect(session().lastLlmResponse?.text).toBe("previous answer");
  });

  it("does not count a hint when WebSocket.send throws", () => {
    TestSocket.current.send.mockImplementationOnce(() => { throw new Error("Closed"); });
    fireEvent.click(tailButton());
    expect(screen.getByRole("alert")).toHaveTextContent("Не удалось отправить запись");
    expect(session().isLlmLoading).toBe(false);
    expect(session().audioHintsUsed).toBe(0);
    expect(session().llmRequestCount).toBe(0);
    expect(session().llmResponses).toHaveLength(0);
  });

  it("does not send service messages or reuse a previous question on empty F8", async () => {
    fireEvent.keyDown(window, { key: "F8" });
    await waitFor(() => expect(session().isLlmLoading).toBe(false));
    expect(requestProxyHint).not.toHaveBeenCalled();
    vi.mocked(requestProxyHint).mockResolvedValueOnce({
      hintId: "3", taskType: "TEXT", question: "question", output: "answer",
    });
    fireEvent.change(question(), { target: { value: "question" } });
    fireEvent.keyDown(window, { key: "F8" });
    fireEvent.keyDown(window, { key: "F8" });
    expect(await screen.findByText("answer")).toBeVisible();
    fireEvent.keyDown(window, { key: "F8" });
    await waitFor(() => expect(session().isLlmLoading).toBe(false));
    expect(requestProxyHint).toHaveBeenCalledOnce();
    expect(requestProxyHint).toHaveBeenCalledWith(expect.objectContaining({ question: "question" }));
    expect(session().llmRequestCount).toBe(1);
  });

  it("sends only the selected turn as background and starts the next question fresh", async () => {
    act(() => { useSettingsStore.setState({ interviewContext: "PostgreSQL" }); });
    await ask("When to add an index?", "Use a B-tree.");
    fireEvent.click(action("Уточнить"));
    expect(question()).toHaveFocus();
    expect(requestProxyHint).toHaveBeenCalledOnce();
    const followUp = await ask("When does it fail?", "On a tiny table.");
    expect(followUp.question).toBe("When does it fail?");
    expect(followUp.context).toContain("PostgreSQL");
    expect(followUp.context).toContain("When to add an index?");
    expect(followUp.context).toContain("Use a B-tree.");
    fireEvent.click(action("Уточнить"));
    const next = await ask("Why?", "A scan is cheaper.");
    expect(next.context).toContain("On a tiny table.");
    expect(next.context).not.toContain("Use a B-tree.");
    const fresh = await ask("What is a lock?", "A way to coordinate access.");
    expect(fresh.context).toBe("Тема и стек:\r\nPostgreSQL");
  });

  it("offers editable presets for voice hints without spending quota or replacing a draft", async () => {
    fireEvent.click(tailButton());
    act(() => TestSocket.current.emit({ type: "hint", output: "voice answer" }));
    fireEvent.click(action("Короче"));
    expect(question()).toHaveValue("Ответь в двух фразах.");
    fireEvent.click(action("Пример"));
    expect(question()).toHaveValue("Приведи пример из практики.");
    expect(requestProxyHint).not.toHaveBeenCalled();
    expect(session().audioHintsUsed).toBe(1);
    fireEvent.change(question(), { target: { value: "My example" } });
    expect(action("Короче")).toBeDisabled();
    fireEvent.click(action("Убрать связь с ответом"));
    expect(question()).toHaveValue("My example");
    fireEvent.click(action("Уточнить"));
    expect(question()).toHaveValue("My example");
    const followUp = await ask("My example", "A practical example.");
    expect(followUp.context).toContain("voice answer");
  });

  it("links clear follow-ups, lets the user opt out, and respects the chosen format", async () => {
    await ask("Что такое MVCC?", "Версии строк");
    fireEvent.change(screen.getByRole("combobox", { name: "Формат подсказки" }), { target: { value: "sql" } });
    const linked = await ask("А почему именно так?", "Контроль версий");
    expect(linked.context).toContain("Версии строк");
    expect(linked.answerMode).toBe("sql");
    fireEvent.change(question(), { target: { value: "Почему?" } });
    expect(screen.getByText("Связано автоматически")).toBeVisible();
    fireEvent.click(action("Убрать связь с ответом"));
    expect((await ask("Почему?", "Уточните тему")).context).toBe("");
    expect((await ask("Расскажите о Kafka", "Брокер")).context).toBe("");
  });

  it("renders only correlated voice fragments and commits the actual final answer", async () => {
    fireEvent.click(tailButton());
    const socket = TestSocket.current;
    const { requestId } = JSON.parse(socket.send.mock.calls.find(([s]) => s.includes('"hint.audio"'))![0]);
    expect(requestId).toBeTruthy();
    act(() => socket.emit({ type: "hint.delta", requestId, text: "first fragment" }));
    expect(screen.getByRole("status")).toHaveTextContent("first fragment");
    act(() => socket.emit({ type: "hint", requestId: "other", output: "late reply" }));
    expect(session().isLlmLoading).toBe(true);
    act(() => socket.emit({ type: "hint", requestId, output: "complete", question: "Voice prompt" }));
    expect(session().lastLlmResponse).toMatchObject({ text: "complete", question: "Voice prompt", isStreaming: false });
    expect(session().llmLatencies).toHaveLength(1);
    expect(session().llmLatencies[0].firstToken).toBeLessThanOrEqual(session().llmLatencies[0].total);
  });

  it("uses only a voice hint ID for automatic follow-ups and respects the opt-out", () => {
    const socket = TestSocket.current;
    const send = () => {
      fireEvent.click(tailButton());
      const requests = socket.send.mock.calls.filter(([s]) => s.includes('"hint.audio"'));
      return JSON.parse(requests.at(-1)![0]);
    };
    const first = send();
    act(() => socket.emit({
      type: "hint", requestId: first.requestId, hintId: "one", output: "prior answer", question: "caching",
    }));
    const previous = session().lastLlmResponse!.id;
    const second = send();
    expect(second).toMatchObject({ previousHintId: "one", context: "", enableFollowUps: true });
    expect(JSON.stringify(second)).not.toContain("prior answer");
    act(() => socket.emit({
      type: "hint", requestId: second.requestId, hintId: "two", linked: true, output: "explanation", question: "Why?",
    }));
    expect(session().lastLlmResponse?.parentId).toBe(previous);
    act(() => { useSettingsStore.setState({ smartFollowUps: false }); });
    const third = send();
    expect(third.enableFollowUps).toBe(false);
    expect(third.previousHintId).toBeUndefined();
    act(() => socket.emit({ type: "hint", requestId: third.requestId, output: "new topic" }));
    expect(session().lastLlmResponse?.parentId).toBeUndefined();
  });

  it("does not reattach the previous clipboard image or its OCR text", async () => {
    fireEvent.paste(question(), { clipboardData: { items: [
      { kind: "file", type: "image/png", getAsFile: () => new Blob(["image"]) },
    ] } });
    await screen.findByAltText("Изображение из буфера обмена");
    const first = await ask("debug", "Try a null check.");
    expect(first.question).toContain("example code");
    fireEvent.click(action("Уточнить"));
    const next = await ask("Where?", "On line two.");
    expect(next.context).toContain("debug");
    expect(next.context).toContain("Try a null check.");
    expect(next.context).not.toContain("example code");
    expect(next.imageBase64Png).toBeUndefined();
    expect(session().uploadsUsed).toBe(1);
  });

  it("restores the answer and association after a failure so F8 can retry", async () => {
    await ask("How?", "Use a queue.");
    fireEvent.click(action("Короче"));
    vi.mocked(requestProxyHint).mockRejectedValueOnce(new Error("Offline"));
    fireEvent.keyDown(window, { key: "F8" });
    await screen.findByRole("alert");
    expect(screen.getByRole("status")).toHaveTextContent("Use a queue.");
    expect(question()).toHaveValue("Ответь в двух фразах.");
    expect(action("Убрать связь с ответом")).toBeEnabled();
    expect(session().llmResponses).toHaveLength(1);
    vi.mocked(requestProxyHint).mockResolvedValueOnce({
      hintId: "retry", taskType: "TEXT", question: "", output: "Retry worked.",
    });
    fireEvent.keyDown(window, { key: "F8" });
    expect(await screen.findByText("Retry worked.")).toBeVisible();
    const [, failed, retry] = vi.mocked(requestProxyHint).mock.calls;
    expect(failed[0].context).toContain("Use a queue.");
    expect(retry[0].context).toEqual(failed[0].context);
    expect(session().llmLatencies).toHaveLength(2);
  });

  it("uses the selected turn for one voice hint, including after a failed attempt", async () => {
    await ask("Why cache?", "Reduce latency.");
    fireEvent.click(action("Уточнить"));
    const socket = TestSocket.current;
    const contexts = () => socket.send.mock.calls
      .map(([message]) => JSON.parse(message))
      .filter((message) => message.type === "hint.audio")
      .map((message) => message.context);
    fireEvent.click(tailButton());
    expect(contexts()[0]).toContain("Reduce latency.");
    act(() => socket.emit({ type: "error", message: "No audio" }));
    expect(screen.getByRole("status")).toHaveTextContent("Reduce latency.");
    fireEvent.click(tailButton());
    expect(contexts()[1]).toBe(contexts()[0]);
    act(() => socket.emit({ type: "hint", output: "Use a TTL." }));
    fireEvent.click(tailButton());
    expect(contexts()[2]).toBe("");
    act(() => socket.emit({ type: "hint", output: "Other answer." }));
  });

  it("detaches on Escape, and never attaches a stale hint to a newer draft", async () => {
    await ask("How?", "Try a retry.");
    fireEvent.click(action("Уточнить"));
    fireEvent.change(question(), { target: { value: "Second" } });
    fireEvent.keyDown(question(), { key: "Escape" });
    expect(question()).toHaveValue("Second");
    expect((await ask("Second", "Second result.")).context).toBe("");
    fireEvent.click(action("Пример"));
    vi.mocked(requestProxyHint).mockRejectedValueOnce(new Error("Offline"));
    fireEvent.keyDown(question(), { key: "Enter" });
    fireEvent.change(question(), { target: { value: "New draft" } });
    await screen.findByRole("alert");
    expect(question()).toHaveValue("New draft");
    expect((await ask("New draft", "Third result.")).context).toBe("");
  });

  it("does not restore a failed preset after the new draft was deliberately cleared", async () => {
    await ask("How?", "Use a queue.");
    fireEvent.click(action("Короче"));
    vi.mocked(requestProxyHint).mockRejectedValueOnce(new Error("Offline"));
    fireEvent.keyDown(question(), { key: "Enter" });
    fireEvent.change(question(), { target: { value: "New draft" } });
    fireEvent.click(action("Очистить вопрос"));
    await screen.findByRole("alert");
    expect(question()).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Убрать связь с ответом" })).toBeNull();
  });

  it("keeps feedback tied to the answer if the follow-up fails while rating it", async () => {
    await ask("Explain", "Initial answer.");
    vi.mocked(submitAiFeedback).mockResolvedValueOnce({ отзываId: "review-1", createdAt: "now" });
    fireEvent.click(action("Хорошо"));
    fireEvent.click(action("Пример"));
    vi.mocked(requestProxyHint).mockRejectedValueOnce(new Error("Offline"));
    fireEvent.keyDown(question(), { key: "Enter" });
    await screen.findByRole("alert");
    expect(screen.getByText(/review-1/)).toBeVisible();
    await ask("Retry", "Second answer.");
    expect(screen.queryByText(/review-1/)).toBeNull();
  });

  it("releases the request on timeout and excludes the failure from latency and history", async () => {
    vi.useFakeTimers();
    const socket = TestSocket.current;
    fireEvent.click(tailButton());
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(socket.readyState).toBe(3);
    expect(screen.getByRole("alert")).toHaveTextContent("Время ожидания");
    expect(session().isLlmLoading).toBe(false);
    expect(session().llmLatencies).toHaveLength(0);
    expect(session().llmResponses).toHaveLength(0);
  });

  it.each(["clipboard", "capture"])("sends only recognized text for %s by default", async (kind) => {
    const proxy = await vi.importActual<typeof import("@/lib/proxy")>("@/lib/proxy");
    const requests: FormData[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      requests.push(init.body as FormData);
      return Response.json({ hintId: "test", taskType: "TEXT", question: "test", output: "stub reply" });
    }));
    vi.mocked(requestProxyHint).mockImplementationOnce((params) =>
      proxy.requestProxyHint({ ...params, customBaseUrl: "https://example.test" }),
    );
    fireEvent.change(question(), { target: { value: "check this" } });
    if (kind === "clipboard") {
      fireEvent.paste(question(), { clipboardData: { items: [
        { kind: "file", type: "image/png", getAsFile: () => new Blob(["test"]) },
      ] } });
      await screen.findByAltText("Изображение из буфера обмена");
      fireEvent.keyDown(question(), { key: "Enter" });
    } else {
      fireEvent.keyDown(window, { key: "F9" });
      fireEvent.click(await screen.findByRole("button", { name: "Распознать весь экран" }));
    }
    expect(await screen.findByText("stub reply")).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(requests[0].get("question")).toContain("example code");
    expect(requests[0].has("image")).toBe(false);
  });

  it("fails closed when the local OCR service is unavailable", async () => {
    vi.mocked(ocrImage).mockRejectedValueOnce(new Error("unavailable"));
    fireEvent.change(question(), { target: { value: "keep this draft" } });
    fireEvent.keyDown(window, { key: "F9" });
    fireEvent.click(await screen.findByRole("button", { name: "Распознать весь экран" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Изображение не отправлено");
    expect(requestProxyHint).not.toHaveBeenCalled();
    expect(session().snipsUsed).toBe(0);
    expect(question()).toHaveValue("keep this draft");
  });

  function hear(id: string, text: string) {
    act(() => session().addMessage({ id, timestamp: Date.now(), source: "interviewer", text, isFinal: true }));
  }

  it("retries the failed phrase without swallowing speech that arrived later", async () => {
    hear("first", "What is a mutex?");
    vi.mocked(requestProxyHint).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
      hintId: "ok", taskType: "TEXT", question: "mutex", output: "success",
    });
    fireEvent.keyDown(window, { key: "F8" });
    await screen.findByRole("alert");
    hear("second", "What is a semaphore?");
    fireEvent.keyDown(window, { key: "F8" });
    expect(await screen.findByText("success")).toBeVisible();
    const calls = vi.mocked(requestProxyHint).mock.calls;
    expect(calls[0][0].question).toContain("mutex");
    expect(calls[1][0].question).toEqual(calls[0][0].question);
    expect(session().contextBuffer.map((phrase) => phrase.id)).toEqual(["second"]);
  });

  it("leaves new speech and revised partials queued during crop and OCR", async () => {
    hear("first", "First question?");
    hear("second", "Partial");
    vi.mocked(requestProxyHint).mockResolvedValueOnce({
      hintId: "ok", taskType: "TEXT", question: "first", output: "first reply",
    });
    fireEvent.keyDown(window, { key: "F9" });
    const send = await screen.findByRole("button", { name: "Распознать весь экран" });
    hear("third", "New question?");
    act(() => session().updateMessage("second", { text: "Corrected question" }));
    fireEvent.click(send);
    await screen.findByText("first reply");
    expect(session().contextBuffer.map((m) => m.text)).toEqual(["Corrected question", "New question?"]);
    vi.mocked(requestProxyHint).mockResolvedValueOnce({
      hintId: "2", taskType: "TEXT", question: "new", output: "second reply",
    });
    fireEvent.keyDown(window, { key: "F8" });
    await screen.findByText("second reply");
    expect(vi.mocked(requestProxyHint).mock.calls[1][0].question).toContain("New question?");
    expect(session().contextBuffer).toEqual([]);
  });

  it("restores an attached image with a failed question and includes it in the retry", async () => {
    act(() => { useSettingsStore.setState({ imageHandlingMode: "send_image" }); });
    vi.mocked(requestProxyHint).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({
      hintId: "4", taskType: "TEXT", question: "debug", output: "retry answer",
    });
    fireEvent.paste(question(), { clipboardData: { items: [
      { kind: "file", type: "image/png", getAsFile: () => new Blob(["image"]) },
    ] } });
    await screen.findByAltText("Изображение из буфера обмена");
    fireEvent.change(question(), { target: { value: "debug" } });
    fireEvent.keyDown(question(), { key: "Enter" });
    await screen.findByRole("alert");
    expect(question()).toHaveValue("debug");
    expect(screen.getByAltText("Изображение из буфера обмена")).toBeVisible();
    fireEvent.keyDown(question(), { key: "Enter" });
    expect(await screen.findByText("retry answer")).toBeVisible();
    expect(requestProxyHint).toHaveBeenLastCalledWith(expect.objectContaining({ imageBase64Png: "iVBORw==" }));
  });

  it("restores a failed text request without overwriting a newer draft", async () => {
    vi.mocked(requestProxyHint).mockRejectedValue(new Error("Offline"));
    fireEvent.change(question(), { target: { value: "first question" } });
    fireEvent.keyDown(question(), { key: "Enter" });
    await screen.findByRole("alert");
    expect(question()).toHaveValue("first question");
    fireEvent.keyDown(question(), { key: "Enter" });
    fireEvent.change(question(), { target: { value: "new draft" } });
    await screen.findByRole("alert");
    expect(question()).toHaveValue("new draft");
    expect(session().llmLatencies).toHaveLength(0);
  });
});
