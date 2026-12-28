import { useCallback, useEffect, useRef, useState } from "react";
import { clearCheckpoint, saveCheckpoint } from "@/lib/checkpoint";

/** Throttle long dictations and flush unsaved text on navigation. */
export function useCheckpoint(
  slot: "interview" | "practice",
  key: string,
  value: unknown | null,
) {
  const [failed, setFailed] = useState(false);
  const latest = useRef<unknown>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    function flush() {
      if (!pending.current) return;
      clearTimeout(pending.current);
      pending.current = null;
      if (key && latest.current) void saveCheckpoint(slot, key, latest.current);
    }
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [key, slot]);

  useEffect(() => {
    const erased = latest.current && !value;
    latest.current = value;
    if (key && erased) clearCheckpoint(slot);
    if (!key || !value || pending.current) return;
    pending.current = setTimeout(() => {
      pending.current = null;
      if (latest.current) {
        void saveCheckpoint(slot, key, latest.current).then((ok) => setFailed(!ok));
      }
    }, 250);
  }, [key, slot, value]);

  const discard = useCallback(() => {
    latest.current = null;
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    clearCheckpoint(slot);
    setFailed(false);
  }, [slot]);

  return { failed, discard };
}
