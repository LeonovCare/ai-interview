import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatProxyHintResponse, requestProxyHint } from "@/lib/proxy";

/**
 * The interview context reaches the assistant as its own multipart part, so it
 * must survive all the way into the request body — a silently dropped part is
 * invisible in the UI and only shows up as vaguer answers.
 */
describe("requestProxyHint", () => {
  let lastBody: FormData | null = null;

  beforeEach(() => {
    lastBody = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        lastBody = init.body as FormData;
        return new Response(
          JSON.stringify({
            hintId: "1",
            taskType: "TEXT",
            question: "q",
            output: "ответ",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
  });

  it("sends the interview context as its own part", async () => {
    await requestProxyHint({
      licenseKey: "key",
      baseUrlPreset: "custom",
      customBaseUrl: "https://example.test",
      question: "что такое MVCC?",
      language: "ru-RU",
      context: "Тема и стек:\nbackend, postgres",
    });

    expect(lastBody?.get("question")).toBe("что такое MVCC?");
    expect(lastBody?.get("context")).toBe("Тема и стек:\nbackend, postgres");
  });

  it("omits the part when there is no context", async () => {
    await requestProxyHint({
      licenseKey: "key",
      baseUrlPreset: "custom",
      customBaseUrl: "https://example.test",
      question: "что такое MVCC?",
      language: "ru-RU",
      context: "   ",
    });

    expect(lastBody?.has("context")).toBe(false);
  });
});

describe("formatProxyHintResponse", () => {
  const hint = { hintId: "1", taskType: "VISION", question: "Review this", output: "" };
  const notice = "...сокращено для удобства чтения";

  it("preserves a long indented code example without applying list item limits", () => {
    const code = [
      "    def compute(values):",
      ...Array.from({ length: 12 }, (_, i) => `        values[${i}] += ${i}`),
      "        return sum(values)",
    ].join("\n");
    const formatted = formatProxyHintResponse({
      ...hint,
      output: "Example",
      code: `\n${code}\n`,
      checklist: ["Test the result"],
    });

    expect(formatted).toBe(`Example\n\nКод:\n${code}\n\nЧек-лист:\n- Test the result`);
  });

  it("marks code only when the line limit is exceeded", () => {
    const lines = Array.from({ length: 48 }, (_, i) => `print(${i})`);
    const expected = `Код:\n${lines.join("\n")}`;
    const code = lines.join("\r\n");
    expect(formatProxyHintResponse({ ...hint, code })).toBe(expected);
    expect(formatProxyHintResponse({ ...hint, code: `${code}\r\nprint(48)` })).toBe(
      `${expected}\n${notice}`,
    );
  });

  it("measures the character limit after normalizing line endings", () => {
    const code = `a\r\n${"x".repeat(2798)}`;
    const expected = `Код:\n${code.replace("\r\n", "\n")}`;
    expect(formatProxyHintResponse({ ...hint, code })).toBe(expected);
    expect(formatProxyHintResponse({ ...hint, code: `${code}y` })).toBe(`${expected}\n${notice}`);
  });

  it("keeps Unicode intact when a character spans the cutoff", () => {
    const prefix = "x".repeat(2799);
    expect(formatProxyHintResponse({ ...hint, code: `${prefix}🚀` })).toBe(
      `Код:\n${prefix}\n${notice}`,
    );
  });
});
