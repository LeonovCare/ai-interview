import { useT } from "@/lib/i18n";
import type { AnswerMode } from "@/lib/types";

import { modes } from "@/lib/answerModes";

export function AnswerModeSelect({ value, onChange, disabled }: {
  value: AnswerMode;
  onChange: (mode: AnswerMode) => void;
  disabled: boolean;
}) {
  const t = useT();
  return (
    <select
      className="h-8 min-w-0 max-w-32 rounded-lg border border-border bg-bg-secondary px-2 text-xs font-medium text-text-primary focus-visible:outline-accent disabled:opacity-60 max-[490px]:w-[84px]"
      aria-label={t("Формат подсказки")}
      title={t("Формат подсказки")}
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value as AnswerMode)}
    >
      {modes.map(([id, name]) => <option key={id} value={id}>{t(name)}</option>)}
    </select>
  );
}
