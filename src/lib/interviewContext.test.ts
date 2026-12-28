import { describe, expect, it } from "vitest";
import {
  ASSISTANT_CONTEXT_MAX_CHARS,
  buildAssistantContext,
} from "@/lib/interviewContext";
import type { ContextFile } from "@/lib/types";

function makeFile(name: string, content: string): ContextFile {
  return {
    id: name,
    name,
    size: content.length,
    mimeType: "text/plain",
    content,
    addedAt: 0,
  };
}

describe("buildAssistantContext", () => {
  it("returns an empty string when there is nothing to send", () => {
    expect(buildAssistantContext({ topic: "   ", files: [] })).toBe("");
  });

  it("selects relevant résumé passages and distinguishes job requirements from evidence", () => {
    const context = buildAssistantContext({
      topic: "Cloud", question: "How did you use Kafka?",
      files: [
        makeFile("CV.pdf", "Unrelated notes. ".repeat(700) + "\nBuilt a Kafka pipeline."),
        { ...makeFile("resume.txt", "AWS required"), role: "vacancy" },
      ],
    });
    expect(context).toContain("Candidate résumé");
    expect(context).toContain("Built a Kafka pipeline.");
    expect(context).toContain("Job requirements, not experience");
    expect(context).toContain("AWS required");
    expect(context.length).toBeLessThanOrEqual(6000);
  });

  it("keeps the topic and names every file", () => {
    const context = buildAssistantContext({
      topic: "backend interview · concurrency",
      files: [makeFile("resume.pdf", "Senior engineer"), makeFile("job.docx", "Kotlin, Postgres")],
    });

    expect(context).toContain("Тема и стек:\nbackend interview · concurrency");
    expect(context).toContain("Файл «resume.pdf»:\nSenior engineer");
    expect(context).toContain("Файл «job.docx»:\nKotlin, Postgres");
  });

  it("skips files whose extraction produced nothing", () => {
    const context = buildAssistantContext({
      topic: "",
      files: [makeFile("empty.txt", "   "), makeFile("ok.txt", "полезный текст")],
    });

    expect(context).not.toContain("empty.txt");
    expect(context).toContain("ok.txt");
  });

  it("shares the budget so one long file cannot crowd out the others", () => {
    const context = buildAssistantContext({
      topic: "тема",
      files: [
        makeFile("huge.pdf", "а".repeat(ASSISTANT_CONTEXT_MAX_CHARS * 2)),
        makeFile("small.txt", "короткий файл"),
      ],
    });

    expect(context.length).toBeLessThanOrEqual(ASSISTANT_CONTEXT_MAX_CHARS);
    expect(context).toContain("[...обрезано]");
    expect(context).toContain("Файл «small.txt»:\nкороткий файл");
  });

  it("uses space left over by a short job description for the résumé", () => {
    const context = buildAssistantContext({
      topic: "Backend",
      files: [
        makeFile("resume.txt", "x".repeat(4900) + "Reduced p99 latency by 30%"),
        makeFile("role.txt", "Database engineer"),
      ],
    });

    expect(context).toContain("Reduced p99 latency by 30%");
    expect(context).not.toContain("[...обрезано]");
    expect(context.indexOf("resume.txt")).toBeLessThan(context.indexOf("role.txt"));
  });

  it("keeps each source within the server limit even with a long topic and 10 files", () => {
    const context = buildAssistantContext({
      topic: "Topic " + "📝".repeat(4000),
      files: Array.from({ length: 10 }, (_, i) =>
        makeFile(`${i}-${"🚀".repeat(90)}.txt`, `Fact ${i} ${"💡".repeat(2000)}`),
      ),
      followUp: {
        question: "Index types? " + "📝".repeat(4000),
        answer: "B-tree " + "📝".repeat(4000),
      },
    });

    expect(context.length).toBeLessThanOrEqual(ASSISTANT_CONTEXT_MAX_CHARS);
    expect(context).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(context).toContain("Topic");
    for (let i = 0; i < 10; i++) expect(context).toContain(`Fact ${i} `);
    expect(context).toContain("Index types?");
    expect(context).toContain("B-tree");
  });

  it("budgets for FormData line endings so the final selected turn reaches the server", () => {
    const context = buildAssistantContext({
      transport: "multipart",
      topic: "Observability\nMetrics",
      files: [
        makeFile("long\nname.txt", "line\nmore\rdata\r\n".repeat(800)),
        makeFile("role.txt", "Performance engineering"),
      ],
      followUp: { question: "Why?\nWhen?", answer: "Throughput matters." },
    });
    const wireText = context.replace(/\r\n?|\n/g, "\r\n");
    expect(wireText.length).toBeLessThanOrEqual(ASSISTANT_CONTEXT_MAX_CHARS);
    expect(wireText).toContain("Performance engineering");
    expect(wireText).toContain("Why?\r\nWhen?");
    expect(wireText.endsWith("Throughput matters.")).toBe(true);
  });

  it("includes only the selected answer when the previous question was spoken", () => {
    const context = buildAssistantContext({
      topic: "",
      files: [],
      followUp: { question: "", answer: "  Try an index.  " },
    });

    expect(context).toBe("Previous answer (reference only):\nTry an index.");
  });

  it("leaves the full budget for a long answer when there is no other background", () => {
    const context = buildAssistantContext({
      topic: "",
      files: [],
      followUp: { question: "", answer: "x".repeat(10000) },
    });

    expect(context).toHaveLength(ASSISTANT_CONTEXT_MAX_CHARS);
    expect(context).toMatch(/\[\.\.\.обрезано\]$/);
  });
});
