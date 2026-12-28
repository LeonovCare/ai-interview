import type { ProxyHintResponse } from "@/lib/proxy";
import { t } from "@/lib/i18n";

/** The final structured hint is authoritative. A disconnected preview is never an answer. */
export async function readHintStream(response: Response, onText: (text: string) => void): Promise<ProxyHintResponse> {
  const incomplete = () => new Error(t("Ответ прервался. Повторите вопрос."));
  if (!response.body) throw incomplete();

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw incomplete();
      size += value.length;
      if (size > 1024 * 1024) throw incomplete();
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          throw incomplete();
        }
        if (event?.type === "delta" && typeof event.text === "string") {
          if (event.text) onText(event.text);
        } else if (event?.type === "done" && typeof event.hint?.output === "string") {
          return event.hint;
        } else {
          throw incomplete();
        }
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
