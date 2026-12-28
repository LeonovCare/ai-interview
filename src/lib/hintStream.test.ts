import { afterEach, describe, expect, it, vi } from "vitest";
import { requestProxyHint } from "@/lib/proxy";

const params = {
  licenseKey: "test", baseUrlPreset: "custom" as const, customBaseUrl: "https://example.test",
  question: "Explain an index", language: "en-US" as const, answerMode: "sql" as const,
};
const final = { hintId: "id", taskType: "TEXT", question: params.question, output: "Ключ 🔑" };
const encode = (frame: object) => new TextEncoder().encode("data: " + JSON.stringify(frame) + "\r\n\r\n");

function streamFixture() {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { stream = controller; },
  });
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    init.signal?.addEventListener("abort", () => stream.error(new Error("aborted")));
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  });
  vi.stubGlobal("fetch", send);
  return { stream, send };
}

afterEach(() => vi.unstubAllGlobals());

describe("hint streaming", () => {
  it("displays fragmented Unicode before the final structured response, with a single request", async () => {
    const { stream, send } = streamFixture();
    const onText = vi.fn();
    const result = requestProxyHint({ ...params, onText });
    for (const byte of encode({ type: "delta", text: "Ключ 🔑" })) stream.enqueue(Uint8Array.of(byte));
    await vi.waitFor(() => expect(onText).toHaveBeenCalledWith("Ключ 🔑"));
    stream.enqueue(encode({ type: "done", hint: final }));
    expect(await result).toEqual(final);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toContain("/api/v1/hint?stream=true&mode=sql");
  });

  it("accepts old JSON without another fetch", async () => {
    const send = vi.fn(async () => Response.json(final));
    vi.stubGlobal("fetch", send);
    const onText = vi.fn();
    expect(await requestProxyHint({ ...params, onText })).toEqual(final);
    expect(send).toHaveBeenCalledOnce();
    expect(onText).not.toHaveBeenCalled();
  });

  it.each(["disconnect", "error", "abort"])("discards an unfinished answer on %s", async (kind) => {
    const { stream, send } = streamFixture();
    const ctl = new AbortController();
    const onText = vi.fn();
    const result = requestProxyHint({ ...params, onText, signal: ctl.signal });
    stream.enqueue(encode({ type: "delta", text: "partial" }));
    await vi.waitFor(() => expect(onText).toHaveBeenCalledOnce());
    if (kind === "abort") ctl.abort();
    else if (kind === "disconnect") stream.close();
    else stream.enqueue(encode({ type: "error", code: "HINT_INCOMPLETE" }));
    await expect(result).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
});
