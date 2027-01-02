export class StreamError extends Error {
  readonly code: "tooManyInstruments" | "invalidSubscription";

  constructor(code: "tooManyInstruments" | "invalidSubscription") {
    super("Stream subscription failed.");
    this.name = "StreamError";
    this.code = code;
  }
}
