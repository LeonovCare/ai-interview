const READY_TIMEOUT_MS = 15_000;
const RETRY_BASE_MS = 1_200;
const MAX_RETRY_MS = 5_000;

export class LiveSttLicenseError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

interface LiveSttConnection {
  socket: WebSocket;
  streamId: string;
}

export function openLiveSttSocket(url: string, signal: AbortSignal): Promise<LiveSttConnection> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Audio connection cancelled"));
      return;
    }

    const socket = new WebSocket(url);
    const timer = setTimeout(() => fail("Audio connection timed out."), READY_TIMEOUT_MS);

    function detach() {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
    }

    function fail(reason: string | Error) {
      detach();
      socket.close();
      reject(typeof reason === "string" ? new Error(reason) : reason);
    }

    function cancel() {
      fail("Audio connection cancelled");
    }

    signal.addEventListener("abort", cancel, { once: true });
    socket.onerror = () => fail("Could not connect to the audio server.");
    socket.onclose = () => fail("Audio socket closed before startup.");
    socket.onmessage = (event) => {
      try {
        const payload = JSON.parse(String(event.data)) as {
          type?: string;
          streamId?: string;
          code?: string;
          message?: string;
        };
        if (payload.type === "error" && payload.code?.startsWith("LICENSE_")) {
          fail(new LiveSttLicenseError(payload.code));
        } else if (payload.type === "error") {
          fail(payload.message || "The audio server rejected the connection.");
        } else if (payload.type === "ready" && payload.streamId?.trim()) {
          detach();
          resolve({ socket, streamId: payload.streamId.trim() });
        }
      } catch {
        fail("Invalid audio server response.");
      }
    };
  });
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

interface LiveSttLoopOptions {
  signal: AbortSignal;
  isActive: () => boolean;
  sendChunk: () => Promise<void>;
  onFailure: (error: unknown, failures: number, delayMs: number) => Promise<void>;
}

// Connection setup and audio capture share one retry budget. A successful
// handshake alone does not reset it if the stream keeps dropping immediately.
export async function runLiveSttLoop({
  signal,
  isActive,
  sendChunk,
  onFailure,
}: LiveSttLoopOptions): Promise<void> {
  let failures = 0;
  while (!signal.aborted && isActive()) {
    try {
      await sendChunk();
      failures = 0;
    } catch (error) {
      if (signal.aborted || !isActive()) return;
      if (error instanceof LiveSttLicenseError) throw error;
      failures += 1;
      const delayMs = Math.min(MAX_RETRY_MS, RETRY_BASE_MS * failures);
      await onFailure(error, failures, delayMs);
      if (signal.aborted || !isActive()) return;
      await waitForRetry(delayMs, signal);
    }
  }
}
