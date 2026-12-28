import { Lightbulb, ListMinus, Reply } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { PrimaryLanguage } from "@/lib/types";

// The model follows the language of the question. Keep drafts in the interview
// language even when the candidate uses a different interface language.
const prompts: Record<PrimaryLanguage, { shorter: string; example: string }> = {
  "en-US": { shorter: "Use two sentences.", example: "Give a practical example." },
  "ru-RU": { shorter: "Ответь в двух фразах.", example: "Приведи пример из практики." },
  "es-ES": { shorter: "Responde en dos frases.", example: "Da un ejemplo práctico." },
  "de-DE": { shorter: "Antworte in zwei Sätzen.", example: "Gib ein Beispiel aus der Praxis." },
  "fr-FR": { shorter: "Réponds en deux phrases.", example: "Donne un exemple concret." },
  "it-IT": { shorter: "Rispondi in due frasi.", example: "Fai un esempio pratico." },
  "pt-BR": { shorter: "Responda em duas frases.", example: "Dê um exemplo prático." },
  "zh-CN": { shorter: "请用两句话回答。", example: "请举一个实际例子。" },
  "ja-JP": { shorter: "二文で答えてください。", example: "具体例を挙げてください。" },
  "ko-KR": { shorter: "두 문장으로 답해 주세요.", example: "실제 예시를 들어 주세요." },
};

export function FollowUpActions({
  language,
  disabled,
  canReplaceDraft,
  onSelect,
}: {
  language: PrimaryLanguage;
  disabled: boolean;
  canReplaceDraft: boolean;
  onSelect: (preset?: string) => void;
}) {
  const t = useT();
  const { shorter, example } = prompts[language];
  const actions = [
    { label: t("Уточнить"), Icon: Reply },
    { label: t("Короче"), Icon: ListMinus, preset: shorter },
    { label: t("Пример"), Icon: Lightbulb, preset: example },
  ];
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1.5">
      {actions.map(({ label, Icon, preset }) => (
        <button
          key={label}
          type="button"
          disabled={disabled || (Boolean(preset) && !canReplaceDraft)}
          onClick={() => onSelect(preset)}
          title={preset}
          className="inline-flex items-center gap-1 rounded-lg bg-accent-muted px-2 py-1.5 text-xs font-medium text-text-primary transition-colors enabled:hover:bg-accent enabled:hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Icon className="h-3.5 w-3.5" />
          {label}
        </button>
      ))}
    </div>
  );
}
