export type AppRequest = {
  type: "PING";
};

export type AppResponse = {
  type: "PONG";
  version: string;
};
