import { expect, vi } from "vitest";
import type { PageMessage, WorkerMessage } from "../shared/messages";

type Listener<T> = (value: T) => void;
type Kind = PageMessage["kind"];
type StorageListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
) => void;

/** The page end of a port. The test plays the worker by hand. */
export class FakePort {
  readonly messages: PageMessage[] = [];
  readonly connectedAt = Date.now();
  open = true;
  private readonly onMessages: Listener<unknown>[] = [];
  private readonly onDisconnects: (() => void)[] = [];
  readonly onMessage = {
    addListener: (listener: Listener<unknown>) =>
      void this.onMessages.push(listener),
  };
  readonly onDisconnect = {
    addListener: (listener: () => void) =>
      void this.onDisconnects.push(listener),
  };

  postMessage(message: PageMessage): void {
    if (!this.open) {
      throw new Error("Attempting to use a disconnected port object");
    }
    expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    this.messages.push(message);
  }

  /** Like Chrome, this does not call the page's own onDisconnect. */
  disconnect(): void {
    this.open = false;
  }

  send(...messages: WorkerMessage[]): void {
    for (const message of messages) {
      for (const listener of this.onMessages) {
        listener(JSON.parse(JSON.stringify(message)));
      }
    }
  }

  /** The worker stops or closes the port. */
  lose(): void {
    this.open = false;
    for (const listener of this.onDisconnects) {
      listener();
    }
  }

  of<K extends Kind>(kind: K): Extract<PageMessage, { kind: K }>[] {
    return this.messages.filter(
      (message): message is Extract<PageMessage, { kind: K }> =>
        message.kind === kind,
    );
  }
}

export const fake = {
  ports: [] as FakePort[],
  storage: [] as StorageListener[],
  /** False: the extension was updated under the page. */
  alive: true,
  kiteStatus: undefined as unknown,
  last: () => fake.ports.at(-1)!,
};

export function setKiteStatus(value: unknown): void {
  fake.kiteStatus = value;
  for (const listener of [...fake.storage]) {
    listener({ kiteStatus: { newValue: value } }, "session");
  }
}

export function installFakeWorker(): void {
  fake.ports = [];
  fake.storage = [];
  fake.alive = true;
  fake.kiteStatus = undefined;
  vi.stubGlobal("chrome", {
    runtime: {
      get id() {
        return fake.alive ? "test" : undefined;
      },
      connect: () => {
        if (!fake.alive) {
          throw new Error("Extension context invalidated.");
        }
        const port = new FakePort();
        fake.ports.push(port);
        return port;
      },
    },
    storage: {
      session: {
        get: async () =>
          fake.kiteStatus === undefined ? {} : { kiteStatus: fake.kiteStatus },
      },
      onChanged: {
        addListener: (listener: StorageListener) =>
          void fake.storage.push(listener),
        removeListener: (listener: StorageListener) => {
          fake.storage = fake.storage.filter((item) => item !== listener);
        },
      },
    },
  });
}
