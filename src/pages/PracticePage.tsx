import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, GraduationCap, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { PageHeader } from "@/components/layout/PageHeader";
import { PracticeAnswers, ReviewCard } from "@/components/interview/SessionReview";
import { readCheckpoint, saveCheckpoint } from "@/lib/checkpoint";
import { useCheckpoint } from "@/hooks/useCheckpoint";
import { buildAssistantContext } from "@/lib/interviewContext";
import { APP_LANGUAGE_OPTIONS } from "@/lib/languages";
import { requestCoach } from "@/lib/proxy";
import { useT } from "@/lib/i18n";
import type { PracticeTurn, PrimaryLanguage, SessionRecord } from "@/lib/types";
import { useSettingsStore } from "@/stores/settings";
import { useHistoryStore } from "@/stores/history";

interface Round {
  id: string;
  startedAt: number;
  role: string;
  goal: number;
  language: PrimaryLanguage;
  documentIds: string[];
  turns: PracticeTurn[];
  question: string;
}

type Draft = { round: Round; answer: string };

export function PracticePage() {
  const t = useT();
  const settings = useSettingsStore();
  const saveSession = useHistoryStore((s) => s.addSession);
  const [role, setRole] = useState(settings.interviewContext.slice(0, 2800));
  const [language, setLanguage] = useState(settings.primaryLanguage);
  const [goal, setGoal] = useState(5);
  const [includeFiles, setIncludeFiles] = useState(false);
  const [round, setRound] = useState<Round | null>(null);
  const [answer, setAnswer] = useState("");
  const [finished, setFinished] = useState<SessionRecord | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [resume, setResume] = useState<Draft | null>(null);
  const [checking, setChecking] = useState(!!settings.apiKey && settings.recoveryEnabled);
  const active = useRef<AbortController | null>(null);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    top.current?.scrollIntoView?.({ block: "start" });
  }, [round, finished]);
  const { apiKey, recoveryEnabled } = settings;
  const snapshot = useMemo(() => round ? { round, answer } : null, [round, answer]);
  const { failed: storageFailed, discard: forget } = useCheckpoint(
    "practice", recoveryEnabled ? apiKey : "", snapshot,
  );
  const area = "w-full resize-y rounded-xl border border-border bg-bg-secondary p-4 text-sm leading-relaxed text-text-primary outline-none placeholder:text-text-muted focus:border-accent";
  const canStart = !checking && !resume && (!!role.trim() || (includeFiles && settings.contextFiles.length > 0));

  useEffect(() => {
    let ignore = false;
    setResume(null);
    setChecking(recoveryEnabled && !!apiKey);
    if (recoveryEnabled && apiKey) {
      void readCheckpoint<Draft>("practice", apiKey).then((value) => {
        if (ignore) return;
        if (value?.round?.question && Array.isArray(value.round.turns) &&
          !useHistoryStore.getState().sessions.some((s) => s.id === value.round.id)) {
          setResume(value);
        }
        setChecking(false);
      });
    }
    return () => {
      ignore = true;
      active.current?.abort();
    };
  }, [apiKey, recoveryEnabled]);

  const send = async (skip = false) => {
    if (active.current || !apiKey || (!round && !canStart)) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(false);
    setConfirmEnd(false);
    const current = round ?? {
      id: crypto.randomUUID(), role: role.trim(), goal, language, startedAt: Date.now(),
      documentIds: includeFiles ? settings.contextFiles.map((file) => file.id) : [],
      turns: [], question: "",
    };
    const turns: PracticeTurn[] = [...current.turns];
    if (round) turns.push({ question: round.question, answer: skip ? "" : answer.trim() });
    const last = turns.length >= current.goal;
    const context = buildAssistantContext({
      topic: current.role, question: current.question,
      files: settings.contextFiles.filter((file) => current.documentIds.includes(file.id)),
    });
    try {
      const reply = await requestCoach({
        task: last ? "REVIEW" : "NEXT", language: current.language, context, turns,
      }, apiKey, settings.customBaseUrl, controller.signal);
      if (controller.signal.aborted) return;
      const turn = turns.at(-1);
      if (turn) {
        turns[turns.length - 1] = { ...turn, feedback: reply.feedback, example: reply.example };
      }
      if (last) {
        const endedAt = Date.now();
        const record: SessionRecord = {
          id: current.id, startedAt: current.startedAt, endedAt, kind: "practice",
          interviewContext: current.role, language: current.language, model: t("Тренировка"), provider: "custom",
          practiceTurns: turns,
          metrics: {
            durationMs: endedAt - current.startedAt, llmRequestCount: turns.length + 1,
            interviewerSpeechRatio: 0, userSpeechRatio: 0, avgFirstTokenLatencyMs: 0, avgTotalLatencyMs: 0,
          },
          finalReport: {
            source: "practice", strengths: reply.strengths, weaknesses: reply.weaknesses,
            improvements: reply.improvements,
            missedQuestions: turns.filter((item) => !item.answer).map((item) => item.question),
          },
        };
        saveSession(record);
        setFinished(record);
        setRound(null);
        forget();
      } else {
        const next = { ...current, turns, question: reply.question };
        setRound(next);
        if (recoveryEnabled) void saveCheckpoint("practice", apiKey, { round: next, answer: "" });
      }
      setAnswer("");
      setResume(null);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  };

  function discard() {
    forget();
    setConfirmEnd(false);
    setError(false);
    setResume(null);
    setRound(null);
    setAnswer("");
  }

  const previous = round?.turns.at(-1);
  const last = round && round.turns.length + 1 === round.goal;
  return (
    <div ref={top} className="mx-auto max-w-4xl space-y-5 px-5 py-8 sm:px-8 [overflow-wrap:anywhere]">
      <PageHeader title={t("Тренировка")} subtitle={t("ИИ задаёт по одному вопросу по вакансии и разбирает ваши ответы.")} />
      {finished?.finalReport ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="inline-flex items-center gap-2 text-sm font-medium text-success"><Check className="h-4 w-4" />{t("Тренировка сохранена в истории")}</p>
            <Button variant="secondary" size="sm" onClick={() => setFinished(null)} icon={<RotateCcw className="h-4 w-4" />}>{t("Ещё раз")}</Button>
          </div>
          <ReviewCard report={finished.finalReport} />
          <PracticeAnswers turns={finished.practiceTurns ?? []} />
        </>
      ) : round ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-medium text-accent">{t("Вопрос {n} из {total}", { n: round.turns.length + 1, total: round.goal })}</p>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirmEnd(!confirmEnd)}>{t("Прервать")}</Button>
          </div>
          {confirmEnd && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-bg-card p-3 text-sm">
              {t("Удалить незавершённую тренировку?")}
              <Button size="xs" variant="danger" onClick={discard}>{t("Удалить")}</Button>
              <Button size="xs" variant="secondary" onClick={() => setConfirmEnd(false)}>{t("Продолжить")}</Button>
            </div>
          )}
          <div className="flex gap-1.5" aria-hidden="true">
            {Array.from({ length: round.goal }, (_, index) => (
              <span key={index} className={`h-1 w-full rounded-full ${index <= round.turns.length ? "bg-accent" : "bg-border"}`} />
            ))}
          </div>
          {previous && (
            <Card title={t("Разбор прошлого ответа")}>
              <p className="text-sm leading-relaxed text-text-secondary">{previous.feedback}</p>
              {previous.example && <details className="mt-2 text-sm"><summary className="cursor-pointer text-accent">{t("Пример ответа")}</summary>
                <p className="mt-2 whitespace-pre-wrap">{previous.example}</p></details>}
            </Card>
          )}
          <Card>
            <h2 aria-live="polite" className="mb-5 text-xl font-semibold leading-relaxed text-text-primary">{round.question}</h2>
            <textarea aria-label={t("Ваш ответ")} className={area} rows={6} maxLength={3000}
              value={answer} disabled={busy} placeholder={t("Сформулируйте ответ своими словами")}
              onChange={(event) => setAnswer(event.target.value)} />
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <Button onClick={() => void send(true)} variant="ghost" size="sm" disabled={busy || !!answer.trim()}>{t("Пропустить")}</Button>
              <Button onClick={() => void send()} disabled={busy || !answer.trim()}
                icon={busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}>
                {last ? t("Получить разбор") : t("Ответить")}
              </Button>
            </div>
          </Card>
        </>
      ) : resume ? (
        <Card title={t("Продолжить тренировку?")}>
          <p className="mb-4 text-sm text-text-secondary">{resume.round.question}</p>
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => {
              setRound(resume.round); setAnswer(resume.answer); setResume(null);
            }}>{t("Продолжить")}</Button>
            <Button variant="secondary" onClick={discard}>{t("Начать заново")}</Button>
          </div>
        </Card>
      ) : (
        <Card>
          <div className="space-y-5">
            <label className="block text-sm font-semibold text-text-primary">{t("Вакансия или тема")}
              <textarea className={area + " mt-2 font-normal"} rows={6} value={role} disabled={busy}
                placeholder={t("Например, Java-разработчик. Spring, PostgreSQL и очереди сообщений.")}
                onChange={(event) => setRole(event.target.value)} maxLength={2800} />
            </label>
            {settings.contextFiles.length > 0 && (
              <label className="flex items-start gap-2 text-sm text-text-secondary">
                <input className="mt-1 accent-accent" type="checkbox" checked={includeFiles} disabled={busy} onChange={(e) => setIncludeFiles(e.target.checked)} />
                <span>{t("Учитывать файлы из обзора")} · {settings.contextFiles.map((file) => file.name).join(", ")}</span>
              </label>
            )}
            <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
              <fieldset>
                <legend className="mb-2 text-xs font-semibold text-text-secondary">{t("Количество вопросов")}</legend>
                <div className="flex gap-2">
                  {[3, 5, 7].map((count) => (
                    <button key={count} aria-pressed={goal === count} disabled={busy} onClick={() => setGoal(count)}
                      className={`h-10 w-12 rounded-xl border text-sm font-semibold ${goal === count ? "border-accent bg-accent-muted text-accent" : "border-border text-text-secondary"}`}>
                      {count}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="text-xs font-semibold text-text-secondary">{t("Язык интервью")}
                <select className="mt-2 block h-10 rounded-xl border border-border bg-bg-card px-3 text-sm" value={language}
                  disabled={busy} onChange={(e) => setLanguage(e.target.value as PrimaryLanguage)}>
                  {APP_LANGUAGE_OPTIONS.map((option) => <option key={option.code} value={option.code}>{option.nativeLabel}</option>)}
                </select>
              </label>
            </div>
            <p className="text-xs leading-relaxed text-text-muted">
              {t("ИИ получит тему, выбранные материалы и ваши ответы. Запросов за тренировку — {n}. Микрофон не используется.", { n: goal + 1 })}
            </p>
            {!apiKey.trim() && <p className="text-sm text-warning">{t("Для тренировки активируйте лицензию в кабинете.")}</p>}
            <Button onClick={() => void send()} disabled={!apiKey.trim() || !canStart || busy}
              icon={busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <GraduationCap className="h-5 w-5" />}>
              {busy ? t("Готовим первый вопрос…") : t("Начать тренировку")}
            </Button>
          </div>
        </Card>
      )}
      {error && <p role="alert" className="rounded-xl bg-danger-muted p-3 text-sm text-danger">{t("Нет ответа от ИИ. Проверьте подключение и лицензию. Введённый текст сохранён.")}</p>}
      {storageFailed && <p className="text-xs text-warning">{t("Не удалось сохранить черновик на устройстве.")}</p>}
    </div>
  );
}
