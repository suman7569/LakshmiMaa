import { openDB, type DBSchema, type IDBPDatabase } from "idb";

export type Frame = { at: number; base64: string };
type Recording = { name: string; frames: Frame[] };
interface Schema extends DBSchema {
  recordings: { key: string; value: Recording };
}

const MAX_BYTES = 20 * 1024 * 1024;
// At speed 0, pause after this many frames so stopReplay() can work.
const FRAMES_PER_TURN = 500;

let dbPromise: Promise<IDBPDatabase<Schema>> | undefined;
let recorder: { frames: Frame[]; bytes: number; full: boolean } | undefined;
let stopCurrent: (() => void) | undefined;

function db(): Promise<IDBPDatabase<Schema>> {
  dbPromise ??= openDB<Schema>("lakshmi-recordings", 1, {
    upgrade(database) {
      database.createObjectStore("recordings", { keyPath: "name" });
    },
  }).catch((error: unknown) => {
    dbPromise = undefined;
    throw error;
  });
  return dbPromise;
}

export function startRecording(): void {
  recorder = { frames: [], bytes: 0, full: false };
}

/** Records binary market messages only. It never sees text messages. */
export function recordBinary(data: ArrayBuffer, at: number): void {
  if (!recorder || recorder.full) {
    return;
  }
  if (recorder.bytes + data.byteLength > MAX_BYTES) {
    recorder.full = true;
    return;
  }
  recorder.frames.push({ at, base64: encode(new Uint8Array(data)) });
  recorder.bytes += data.byteLength;
}

export async function stopRecording(
  name: string,
): Promise<{ frames: number; bytes: number; full: boolean }> {
  if (!recorder) {
    throw new Error("No recording is running.");
  }
  const { frames, bytes, full } = recorder;
  await (await db()).put("recordings", { name, frames });
  recorder = undefined;
  return { frames: frames.length, bytes, full };
}

export async function listRecordings(): Promise<string[]> {
  return (await db()).getAllKeys("recordings");
}

export async function deleteRecording(name: string): Promise<void> {
  await (await db()).delete("recordings", name);
}

export async function exportRecording(name: string): Promise<string> {
  return JSON.stringify({ name, frames: await loadFrames(name) });
}

export async function importRecording(
  name: string,
  text: string,
): Promise<void> {
  const frames = readFrames(text);
  if (!frames) {
    throw new Error("This is not a valid recording.");
  }
  await (await db()).put("recordings", { name, frames });
}

export async function loadFrames(name: string): Promise<Frame[]> {
  const recording = await (await db()).get("recordings", name);
  if (!recording) {
    throw new Error("Recording not found.");
  }
  return recording.frames;
}

/** Resolves at the end or after stopPlaying(). Speed 0 does not wait. */
export function playFrames(
  frames: Frame[],
  speed: number,
  onFrame: (data: ArrayBuffer, at: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const finish = () => {
      stopped = true;
      clearTimeout(timer);
      stopCurrent = undefined;
      resolve();
    };
    stopCurrent = finish;
    const next = () => {
      try {
        for (let turn = 0; turn < FRAMES_PER_TURN && !stopped; turn += 1) {
          const frame = frames[index];
          if (!frame) {
            finish();
            return;
          }
          index += 1;
          onFrame(decode(frame.base64).buffer, frame.at);
          const following = frames[index];
          if (speed > 0 && following) {
            if (!stopped) {
              timer = setTimeout(next, (following.at - frame.at) / speed);
            }
            return;
          }
        }
        if (!stopped) {
          timer = setTimeout(next, 0);
        }
      } catch (error) {
        stopCurrent = undefined;
        reject(error);
      }
    };
    next();
  });
}

export function stopPlaying(): void {
  stopCurrent?.();
}

function readFrames(text: string): Frame[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(value) || !Array.isArray(value.frames)) {
    return undefined;
  }
  const frames: Frame[] = [];
  let previous = 1;
  let bytes = 0;
  for (const frame of value.frames as unknown[]) {
    if (!isObject(frame)) {
      return undefined;
    }
    const { at, base64 } = frame;
    if (
      typeof at !== "number" ||
      !Number.isSafeInteger(at) ||
      at < previous ||
      typeof base64 !== "string" ||
      base64 === ""
    ) {
      return undefined;
    }
    bytes += Math.floor((base64.replace(/=+$/u, "").length * 3) / 4);
    if (bytes > MAX_BYTES || !isBase64(base64)) {
      return undefined;
    }
    previous = at;
    frames.push({ at, base64 });
  }
  return frames;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isBase64(text: string): boolean {
  try {
    return btoa(atob(text)) === text;
  } catch {
    return false;
  }
}

function encode(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return btoa(text);
}

function decode(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index);
  }
  return bytes;
}
