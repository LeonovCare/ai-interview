import type { ContextFile } from "@/lib/types";

/** Kept in sync with `app.openai.hintContextMaxChars` on the backend. */
export const ASSISTANT_CONTEXT_MAX_CHARS = 6000;
export const CONTEXT_FILE_MAX_COUNT = 10;
const MAX_FILE_NAME_CHARS = 80;

type ContextBlock = {
  header: string;
  text: string;
  weight: number;
};

export function buildAssistantContext(params: {
  topic: string;
  files: ContextFile[];
  transport?: "multipart" | "websocket";
  followUp?: { question: string; answer: string } | null;
}): string {
  // FormData expands each line break to CRLF. Budget the actual wire text so
  // a résumé with many lines cannot cause the server to drop the last block.
  const newline = params.transport === "multipart" ? "\r\n" : "\n";
  const separator = newline.repeat(2);
  const blocks: ContextBlock[] = [];
  function add(header: string, text: string, weight = 1) {
    if (!text.trim()) return;
    blocks.push({
      header: header + newline,
      text: text.trim().replace(/\r\n?|\n/g, newline),
      weight,
    });
  }

  add("Тема и стек:", params.topic);
  const files = params.files.filter((file) => file.content.trim()).slice(0, CONTEXT_FILE_MAX_COUNT);
  for (const file of files) {
    const name = truncate(file.name.replace(/[\r\n]+/g, " "), MAX_FILE_NAME_CHARS, "…");
    add(`Файл «${name}»:`, file.content);
  }

  if (params.followUp?.answer.trim()) {
    add("Previous question (reference only):", params.followUp.question);
    // Keep the selected answer at least as prominent as all the files together.
    add("Previous answer (reference only):", params.followUp.answer, Math.max(3, files.length));
  }

  // Count headers, separators and truncation marks in UTF-16 units, as on the server.
  let remaining = ASSISTANT_CONTEXT_MAX_CHARS - blocks.map((b) => b.header).join(separator).length;
  let weight = blocks.reduce((total, block) => total + block.weight, 0);
  // Fit small sources first so longer sources can use their spare space. Keep display order.
  const bySize = [...blocks].sort((a, b) => a.text.length / a.weight - b.text.length / b.weight);
  for (const block of bySize) {
    const share = Math.floor((remaining * block.weight) / weight);
    block.text = truncate(block.text, share, newline + "[...обрезано]");
    remaining -= block.text.length;
    weight -= block.weight;
  }

  return blocks.map((block) => block.header + block.text).join(separator);
}

function truncate(value: string, limit: number, mark: string): string {
  if (value.length <= limit) return value;
  const end = limit - mark.length;
  const prefix = value.slice(0, end).replace(/[\uD800-\uDBFF]$/u, "");
  return prefix.trimEnd() + mark;
}
