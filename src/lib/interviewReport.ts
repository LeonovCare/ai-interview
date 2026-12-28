import type { FinalReport, SessionRecord } from "@/lib/types";
import { t } from "@/lib/i18n";

function unique(lines: (string | undefined)[]): string[] {
  const values = lines.map((value) => value?.replace(/\s+/g, " ").trim()).filter((v): v is string => !!v);
  return [...new Set(values)];
}

/** A review shares questions only. Assistant suggestions are not the candidate's spoken answers. */
export function reviewQuestions(session: SessionRecord): string[] {
  const pending = session.pendingQuestions ?? [];
  const turns = (session.aiResponses ?? []).filter((item) => !item.isStreaming && !item.parentId);
  const asked = turns.map((item) => item.question);
  const prior = asked.some(Boolean) ? [] : (session.transcript ?? [])
    .filter((item) => item.source !== "ai_marker" && item.isFinal && /[?？]/.test(item.text))
    .map((item) => item.text);
  return unique([...pending, ...asked.reverse(), ...prior.reverse()])
    .slice(0, 12).map((q) => q.slice(0, 1500).replace(/[\uD800-\uDBFF]$/u, ""));
}

function excerpt(s: string) {
  const chars = Array.from(s);
  return chars.length <= 110 ? s : chars.slice(0, 109).join("") + "…";
}

export function localReport(session: SessionRecord): FinalReport {
  const questions = reviewQuestions(session);
  const completed = (session.aiResponses ?? []).filter((item) => !item.isStreaming && !!item.text.trim());
  const followUps = completed.filter((item) => item.parentId).length;
  const missing = unique(session.pendingQuestions ?? []).map(excerpt);
  const focus = excerpt(missing[0] || questions[0] || session.interviewContext || t("основная тема интервью"));
  const examples = unique(completed.filter((item) => item.parentId)
    .map((reply) => completed.find((other) => other.id === reply.parentId)?.question));
  const strengths = completed.length ? [
    t("Сохранено подсказок — {count}. Уточнений — {links}.", { count: completed.length, links: followUps }),
    ...examples.slice(0, 2).map((q) => t("Разобрали подробнее «{topic}»", { topic: excerpt(q) })),
  ] : [];
  const weaknesses = questions.filter((q) => !missing.includes(excerpt(q))).slice(0, 3).map(excerpt);
  const improvements = [
    t("Ответьте без подсказки за минуту на вопрос «{topic}».", { topic: focus }),
    t("Подберите пример из своего проекта. Объясните решение и одно ограничение."),
    questions.length > 1
      ? t("Завтра повторите «{topic}» и сравните два подхода.", { topic: excerpt(questions[1]) })
      : t("Завтра повторите ответ вслух и проверьте, что можете объяснить компромисс."),
  ];
  return {
    source: "local",
    summary: t("Разбор по сохранённым вопросам и подсказкам. Устные ответы кандидата не оценивались."),
    strengths, weaknesses, missedQuestions: missing, improvements,
  };
}
