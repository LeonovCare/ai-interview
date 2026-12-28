import type { AnswerMode } from "@/lib/types";

export const modes: ReadonlyArray<[AnswerMode, string]> = [
  ["auto", "Авто"],
  ["algorithm", "Алгоритмы"],
  ["design", "System Design"],
  ["sql", "SQL"],
  ["review", "Ревью кода"],
  ["debug", "Отладка"],
];
