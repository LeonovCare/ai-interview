import type { ContextFile, DocumentRole, LlmResponse } from "@/lib/types";

/** Kept in sync with `app.openai.hintContextMaxChars` on the backend. */
export const ASSISTANT_CONTEXT_MAX_CHARS = 6000;
export const CONTEXT_FILE_MAX_COUNT = 10;
const MAX_FILE_NAME_CHARS = 80;

/** A filename is only a suggestion. The role chosen on the dashboard always wins. */
export function documentRole(file: Pick<ContextFile, "name" | "role">): DocumentRole {
  if (file.role === "resume" || file.role === "vacancy" || file.role === "reference") return file.role;
  const name = file.name.toLowerCase();
  if (/ваканси|vacancy|job[\s._-]*(?:desc|spec)|(?:^|[\s._-])(?:job|jd)(?:[\s._-]|$)/u.test(name)) return "vacancy";
  if (/резюме|r[ée]sum[ée]|(?:^|[\s._-])cv(?:[\s._-]|$)/u.test(name)) return "resume";
  return "reference";
}

const evidenceLabel: Record<DocumentRole, string> = {
  resume: "Candidate résumé",
  vacancy: "Job requirements, not experience",
  reference: "Reference, not evidence of experience",
};

// Short, referential prompts only. Explicit reply selection still takes precedence.
export function recentReference(last: LlmResponse | null, input: string, now: number): boolean {
  if (!last?.text || last.isStreaming || now - last.timestamp > 180_000 || now < last.timestamp) return false;
  const q = input.toLowerCase().trim().replace(/[.!?…¿¡。？！]+/gu, "").replace(/\s+/g, " ");
  if (!q || q.length > 96) return false;
  return /^(?:а |и |но )?(?:почему( именно)?( так| это| он| она| здесь| тогда)?|поясни( подробнее)?|подробнее|приведи пример|какие (?:у (?:этого|него|неё) )?(?:риски|минусы|альтернативы)|как это (?:сделать|работает|проверить|реализовать)|что (?:это|ты) (?:значит|имеешь в виду)|можно (?:пример|короче|подробнее))$/u.test(q)
    || /^(?:and |but )?(?:why( exactly| is that| so| that| this approach)?|how (?:so|does (?:that|it) work)|what (?:about the trade-?offs|are the downsides)|could you elaborate|give (?:me )?an example|tell me more|explain that)$/u.test(q)
    || /^(?:por qué|warum|pourquoi|perché|por quê|为什么|なぜ|왜)$/u.test(q);
}

// Prefer actual matching passages in long documents. Keep nearby lines for context.
function relevantPassages(content: string, question: string): string {
  if (content.length <= 600 || !question.trim()) return content;
  const terms = [...new Set(question.toLowerCase().match(/[\p{L}\d+#.]{3,}/gu)) ]
    .filter((word) => !/^(?:the|what|how|why|with|что|это|почему|как|или|для|про|расскажи|опыт)$/u.test(word))
    .slice(0, 16);
  if (!terms.length) return content;
  const chunks = content.match(/[\s\S]{1,420}(?:\n|\s|$)|[\s\S]{1,420}/gu) ?? [];
  const rank = chunks.map((value, index) => {
    const lower = value.toLowerCase();
    return { index, score: terms.reduce((n, term) => n + Number(lower.includes(term)), 0) };
  });
  rank.sort((a, b) => b.score - a.score || a.index - b.index);
  if (!rank[0]?.score || rank[0].index === 0) return content;
  const best = rank[0].index;
  return [chunks[best], ...chunks.slice(0, best), ...chunks.slice(best + 1)].join("\n");
}

type ContextBlock = {
  header: string;
  text: string;
  weight: number;
};

export function buildAssistantContext(params: {
  topic: string;
  question?: string;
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
    add(`[${evidenceLabel[documentRole(file)]}] Файл «${name}»:`, relevantPassages(file.content, params.question ?? ""));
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
