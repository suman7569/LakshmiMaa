import { expect, vi } from "vitest";

/** A fake Kite socket server for tests. Used with fake timers only. */
export const world = {
  sockets: [] as FakeSocket[],
  /** up: opens and sends heartbeats. down: refuses. hang: never answers. */
  network: "up" as "up" | "down" | "hang",
  /** False: the test opens sockets and sends messages by hand. */
  automatic: true,
};

export class FakeSocket {
  static readonly OPEN = 1;
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: unknown[] = [];
  readonly createdAt = Date.now();
  private heartbeat: ReturnType<typeof setInterval> | undefined;

  constructor(readonly url: string) {
    // Checked here, so every test covers it.
    if (openSockets().length > 0) {
      tooManySockets += 1;
    }
    world.sockets.push(this);
    if (world.automatic) {
      setTimeout(() => this.answer(), 50);
    }
  }

  send(text: string): void {
    if (this.readyState !== 1) {
      throw new Error("Sent on a socket that is not open.");
    }
    this.sent.push(JSON.parse(text));
  }

  /** Like a real socket when offline, this does not report a close event. */
  close(): void {
    this.readyState = 2;
    clearInterval(this.heartbeat);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  message(data: unknown): void {
    this.onmessage?.({ data });
  }

  /** The server or the network ends the connection. */
  drop(): void {
    this.readyState = 3;
    clearInterval(this.heartbeat);
    this.onclose?.();
  }

  private answer(): void {
    if (this.readyState !== 0 || world.network === "hang") {
      return;
    }
    if (world.network === "down") {
      this.drop();
      return;
    }
    this.open();
    this.heartbeat = setInterval(() => {
      if (world.network === "up") {
        this.message(new ArrayBuffer(1));
      }
    }, 1_000);
  }
}

let tooManySockets = 0;

export function openSockets(): FakeSocket[] {
  return world.sockets.filter((socket) => socket.readyState < 2);
}

export function resetWorld(): void {
  world.sockets = [];
  world.network = "up";
  world.automatic = true;
  tooManySockets = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
}

export function checkOneSocket(): void {
  expect(tooManySockets, "two sockets at the same time").toBe(0);
}

export function wait(ms: number): Promise<unknown> {
  return vi.advanceTimersByTimeAsync(ms);
}

export function ltpMessage(token: number, paise: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(12));
  view.setUint16(0, 1);
  view.setUint16(2, 8);
  view.setUint32(4, token);
  view.setInt32(8, paise);
  return view.buffer;
}

export function fullMessage(
  token: number,
  paise: number,
  oi: number,
): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(188));
  view.setUint16(0, 1);
  view.setUint16(2, 184);
  view.setUint32(4, token);
  view.setInt32(8, paise);
  view.setUint32(52, oi);
  view.setUint32(68, 25);
  view.setInt32(72, paise);
  view.setUint16(76, 3);
  return view.buffer;
}
