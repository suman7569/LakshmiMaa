import { getApiSession } from "../auth";
import type { Mode } from "../../shared/types/stream";

export type Attempt = {
  number: number;
  socket: WebSocket;
  opened: boolean;
  firstMessage: boolean;
};
export type ConnectionCallbacks = {
  onOpen: (attempt: Attempt) => void;
  onMessage: (attempt: Attempt, data: unknown) => void;
  onClose: (attempt: Attempt) => void;
  onError: (attempt: Attempt) => void;
  onSession?: (token: string) => void;
};

let attemptNumber = 0;

export async function openAttempt(
  callbacks: ConnectionCallbacks,
  wanted: () => boolean,
  number?: number,
): Promise<Attempt | undefined> {
  const session = await getApiSession("stream");
  if (!wanted() || !session) {
    return undefined;
  }
  const attemptNumberValue = number ?? ++attemptNumber;
  const url =
    `wss://ws.kite.trade?api_key=${encodeURIComponent(session.apiKey)}` +
    `&access_token=${encodeURIComponent(session.accessToken)}`;
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  const attempt: Attempt = {
    number: attemptNumberValue,
    socket,
    opened: false,
    firstMessage: false,
  };
  callbacks.onSession?.(session.accessToken);
  socket.onopen = () => {
    if (wanted()) {
      attempt.opened = true;
      callbacks.onOpen(attempt);
    }
  };
  socket.onmessage = (event) => {
    if (wanted()) {
      attempt.firstMessage = true;
      callbacks.onMessage(attempt, event.data);
    }
  };
  socket.onclose = () => {
    if (wanted()) {
      callbacks.onClose(attempt);
    }
  };
  socket.onerror = () => {
    if (wanted()) {
      callbacks.onError(attempt);
    }
  };
  return attempt;
}

export function closeAttempt(attempt: Attempt | undefined): void {
  if (!attempt) {
    return;
  }
  attempt.socket.onopen = null;
  attempt.socket.onmessage = null;
  attempt.socket.onclose = null;
  attempt.socket.onerror = null;
  try {
    attempt.socket.close();
  } catch {
    // Closing is best effort; the attempt is dropped at once.
  }
}

export function sendSubscriptions(
  socket: WebSocket,
  desired: Map<number, Mode>,
): void {
  const tokens = Array.from(desired.keys());
  if (tokens.length) {
    socket.send(JSON.stringify({ a: "subscribe", v: tokens }));
  }
  for (const mode of ["ltp", "quote", "full"] as const) {
    const values = Array.from(desired)
      .filter(([, value]) => value === mode)
      .map(([token]) => token);
    if (values.length) {
      socket.send(JSON.stringify({ a: "mode", v: [mode, values] }));
    }
  }
}
