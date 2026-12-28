import { useEffect, useRef, useState } from "react";
import { Check, ClipboardList, Sparkles, Target } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";
import { localReport, reviewQuestions } from "@/lib/interviewReport";
import { requestCoach } from "@/lib/proxy";
import type { FinalReport, PracticeTurn, SessionRecord } from "@/lib/types";
import { useHistoryStore } from "@/stores/history";
import { useSettingsStore } from "@/stores/settings";

export function ReviewCard({ report }: { report: FinalReport }) {
  const t = useT();
  const live = report.source === "local" || report.source === "debrief";
  const sections = [
    { name: live ? t("Что разобрали") : t("Сильные стороны"), entries: report.strengths, icon: Check },
    { name: live ? t("Темы для повторения") : t("Что доработать"), entries: report.weaknesses, icon: Target },
    { name: live ? t("Вопросы без подсказки") : t("Пропущенные вопросы"), entries: report.missedQuestions, icon: ClipboardList },
  ];
  return (
    <Card title={t("Финальный отчёт")}>
      <div className="space-y-4 text-sm leading-relaxed [overflow-wrap:anywhere]">
        {report.summary && <p className="text-xs text-text-muted">{report.summary}</p>}
        {sections.map(({ name, entries, icon: Icon }) => entries?.length ? (
          <div key={name}>
            <h4 className="mb-1 flex items-center gap-1.5 font-semibold text-text-primary">
              <Icon className="h-4 w-4 text-accent" />{name}
            </h4>
            <ul className="list-disc space-y-1 pl-5 text-text-secondary">
              {entries.map((item, index) => <li key={index}>{item}</li>)}
            </ul>
          </div>
        ) : null)}
        <section className="space-y-2.5 rounded-xl bg-accent-muted p-4">
          <h4 className="font-semibold text-text-primary">{t("План подготовки")}</h4>
          {report.improvements.map((item, index) => (
            <div key={index} className="flex gap-2.5 text-text-secondary">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[11px] font-bold text-white">
                {index + 1}
              </span>
              <span>{item}</span>
            </div>
          ))}
        </section>
      </div>
    </Card>
  );
}

export function PracticeAnswers({ turns }: { turns: PracticeTurn[] }) {
  const t = useT();
  return (
    <Card title={t("Вопросы и ответы")}>
      {turns.map((turn, index) => (
        <details className="group border-b border-border py-3 text-sm last:border-0 [overflow-wrap:anywhere]" key={index}>
          <summary className="cursor-pointer font-medium text-text-primary">{index + 1}. {turn.question}</summary>
          <p className="my-2 whitespace-pre-wrap text-text-secondary">{turn.answer || t("Вопрос пропущен")}</p>
          {turn.feedback && <p className="rounded-lg bg-bg-secondary p-3 text-text-secondary">{turn.feedback}</p>}
          {turn.example && <p className="mt-2 text-text-secondary"><strong>{t("Пример ответа")}</strong> · {turn.example}</p>}
        </details>
      ))}
    </Card>
  );
}

export function SessionReview({ session }: { session: SessionRecord }) {
  const t = useT();
  const save = useHistoryStore((state) => state.updateReport);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const questions = reviewQuestions(session);

  useEffect(() => () => { controller.current?.abort(); }, []);
  const review = async () => {
    if (controller.current || !questions.length) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(false);
    const settings = useSettingsStore.getState();
    try {
      const reply = await requestCoach({
        task: "DEBRIEF", language: session.language ?? settings.primaryLanguage, context: "",
        turns: questions.map((question) => ({ question, answer: "" })),
      }, settings.apiKey, settings.customBaseUrl, request.signal);
      if (!request.signal.aborted) {
        save(session.id, {
          ...localReport(session), source: "debrief", weaknesses: reply.weaknesses,
          improvements: reply.improvements,
          summary: t("ИИ подобрал упражнения по вопросам интервью. Устные ответы не оценивались."),
        });
      }
    } catch {
      if (!request.signal.aborted) setError(true);
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  };

  const report = session.finalReport;
  return (
    <>
      {report ? <ReviewCard report={report} /> : (
        <Button variant="secondary" size="sm" onClick={() => save(session.id, localReport(session))}>
          {t("Составить отчёт на устройстве")}
        </Button>
      )}
      {session.practiceTurns && <PracticeAnswers turns={session.practiceTurns} />}
      {session.kind !== "practice" && report?.source !== "debrief" && questions.length > 0 && (
        <details className="rounded-2xl border border-border bg-bg-card p-4 text-sm text-text-secondary">
          <summary className="cursor-pointer font-semibold text-text-primary">{t("Разобрать вопросы с ИИ")}</summary>
          <p className="my-3 text-xs">{t("На сервер уйдут только перечисленные вопросы. Это один запрос к ИИ.")}</p>
          <ol className="mb-4 max-h-48 list-decimal space-y-1 overflow-y-auto pl-5 text-xs [overflow-wrap:anywhere]">
            {questions.map((question, index) => <li key={index}>{question}</li>)}
          </ol>
          <Button size="sm" disabled={busy} onClick={review} icon={<Sparkles className="h-4 w-4" />}>
            {busy ? t("Готовим разбор…") : t("Отправить вопросы и получить упражнения")}
          </Button>
          {error && <p role="alert" className="mt-2 text-xs text-danger">{t("Разбор не получен. Проверьте подключение и лицензию, затем повторите.")}</p>}
        </details>
      )}
    </>
  );
}
