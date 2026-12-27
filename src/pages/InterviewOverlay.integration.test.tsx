import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewOverlay } from "@/pages/InterviewOverlay";
import { useSessionStore } from "@/stores/session";
import { useSettingsStore } from "@/stores/settings";
import { useLicenseStore } from "@/stores/license";
import { requestProxyHint } from "@/lib/proxy";
import { probeAudioDevices } from "@/lib/tauri";

const capture = vi.hoisted(() => ({ empty: false, quiet: false, count: 0 }));
vi.mock("@/lib/imageCrop", () => ({ blobToBase64Png: async () => "iVBORw==" }));
vi.mock("@/hooks/useGlobalShortcuts", () => ({ useGlobalShortcuts: vi.fn() }));
vi.mock("@/lib/diagnostics", () => ({ logInfo: vi.fn(), logWarn: vi.fn(), logError: vi.fn() }));
vi.mock("@/lib/proxy", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/proxy")>(),
  requestProxyHint: vi.fn(),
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
    ocrImage: async () => "example code",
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

describe("interview hint lifecycle", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    Object.assign(capture, { empty: false, quiet: false, count: 0 });
    vi.stubGlobal("WebSocket", TestSocket);
    Element.prototype.scrollIntoView = vi.fn();
    useSettingsStore.setState({ apiKey: "test", appLanguage: "ru", audioHintWindowSeconds: 10 });
    useLicenseStore.setState({ authStatus: "active" });
    session().startSession();
    render(<InterviewOverlay />);
    await waitFor(() => expect(voiceButton()).toBeEnabled(), { timeout: 4000 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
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

  it("restores an attached image with a failed question and includes it in the retry", async () => {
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
