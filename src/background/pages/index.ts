import { createRouter } from "./router";
import { requestDefinitions } from "../../shared/messages";
import { startPagePorts } from "./ports";
import { RequestError } from "./errors";

const router = createRouter(requestDefinitions);

export const handleRequest = router.handleRequest;
export const runRequest = router.run;
export { startPagePorts, RequestError };
