import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLiveSttSocket, runLiveSttLoop } from "@/lib/liveSttConnection";

class FakeSocket {
  static sockets: FakeSocket[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn();

  constructor() {
    FakeSocket.sockets.push(this);
  }

  ready() {
    this.onmessage?.({ data: JSON.stringify({ type: "ready", streamId: "stream" }) });
  }
}

describe("live audio recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.sockets = [];
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("retries failed handshakes and resets the delay after audio resumes", async () => {
    const controller = new AbortController();
    const delays: number[] = [];
    let connected = false;
    const loop = runLiveSttLoop({
      signal: controller.signal,
      isActive: () => true,
      sendChunk: async () => {
        if (connected) throw new Error("stream interrupted");
        const { streamId } = await openLiveSttSocket("wss://example.com", controller.signal);
        connected = streamId === "stream";
      },
      onFailure: async (_, __, delayMs) => {
        delays.push(delayMs);
      },
    });

    FakeSocket.sockets[0].onerror?.();
    await vi.advanceTimersByTimeAsync(1200);
    FakeSocket.sockets[1].onclose?.();
    await vi.advanceTimersByTimeAsync(2400);
    FakeSocket.sockets[2].ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(connected).toBe(true);
    expect(delays).toEqual([1200, 2400, 1200]);

    controller.abort();
    await loop;
    expect(vi.getTimerCount()).toBe(0);
    expect(FakeSocket.sockets).toHaveLength(3);
  });

  it("returns a license rejection without repeatedly opening sockets", async () => {
    const { signal } = new AbortController();
    const onFailure = vi.fn();
    const loop = runLiveSttLoop({
      signal,
      isActive: () => true,
      sendChunk: async () => {
        await openLiveSttSocket("wss://example.com", signal);
      },
      onFailure,
    });
    FakeSocket.sockets[0].onmessage?.({
      data: JSON.stringify({ type: "error", code: "LICENSE_EXPIRED" }),
    });
    await expect(loop).rejects.toMatchObject({ code: "LICENSE_EXPIRED" });
    expect(onFailure).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes a timed-out socket and ignores its late ready event", async () => {
    const connection = openLiveSttSocket("wss://example.com", new AbortController().signal);
    const failure = expect(connection).rejects.toThrow(/timed out/);
    const socket = FakeSocket.sockets[0];
    await vi.advanceTimersByTimeAsync(15_000);
    await failure;
    socket.ready();
    expect(socket.onmessage).toBeNull();
    expect(socket.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a pending handshake without scheduling another attempt", async () => {
    const controller = new AbortController();
    const onFailure = vi.fn();
    const loop = runLiveSttLoop({
      signal: controller.signal,
      isActive: () => true,
      sendChunk: async () => {
        await openLiveSttSocket("wss://example.com", controller.signal);
      },
      onFailure,
    });
    controller.abort();
    await loop;
    expect(FakeSocket.sockets[0].close).toHaveBeenCalledOnce();
    expect(onFailure).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
