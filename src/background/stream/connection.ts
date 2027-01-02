import { getApiSession } from "../auth";
import type { SubscriptionPlan } from "./subscriptions";

export type Attempt = { socket: WebSocket };
export type ConnectionCallbacks = {
  onSession: () => void;
  onOpen: (socket: WebSocket) => void;
  onMessage: (data: unknown) => void;
  onClose: () => void;
};

/** Opens one socket. Returns undefined if nobody is logged in. */
export async function openAttempt(
  isWanted: () => boolean,
  callbacks: ConnectionCallbacks,
): Promise<Attempt | undefined> {
  const session = await getApiSession("stream");
  if (!session || !isWanted()) {
    return undefined;
  }
  callbacks.onSession();
  const socket = new WebSocket(
    `wss://ws.kite.trade?api_key=${encodeURIComponent(session.apiKey)}` +
      `&access_token=${encodeURIComponent(session.accessToken)}`,
  );
  socket.binaryType = "arraybuffer";
  // Late events of an old socket are ignored by the isWanted check.
  socket.onopen = () => {
    if (isWanted()) {
      callbacks.onOpen(socket);
    }
  };
  socket.onmessage = (event) => {
    if (isWanted()) {
      callbacks.onMessage(event.data);
    }
  };
  socket.onclose = () => {
    if (isWanted()) {
      callbacks.onClose();
    }
  };
  return { socket };
}

/** Drops the socket at once. Its close event may never come when offline. */
export function closeAttempt(attempt: Attempt | undefined): void {
  if (!attempt) {
    return;
  }
  const { socket } = attempt;
  socket.onopen = null;
  socket.onmessage = null;
  socket.onclose = null;
  try {
    socket.close();
  } catch {
    // The socket is already dropped.
  }
}

export function sendPlan(socket: WebSocket, plan: SubscriptionPlan): void {
  if (plan.unsubscribe.length) {
    socket.send(JSON.stringify({ a: "unsubscribe", v: plan.unsubscribe }));
  }
  if (plan.subscribe.length) {
    socket.send(JSON.stringify({ a: "subscribe", v: plan.subscribe }));
  }
  for (const { mode, tokens } of plan.mode) {
    socket.send(JSON.stringify({ a: "mode", v: [mode, tokens] }));
  }
}
