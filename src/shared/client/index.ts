import { createPageClient } from "./pageClient";
import { TickStore } from "./tickStore";

export const client = createPageClient();
export const tickStore = new TickStore(client);
export { createPageClient } from "./pageClient";
export { TickStore } from "./tickStore";
export { PageRequestError } from "./errors";
export {
  useTick,
  useTicks,
  useStreamStatus,
  useSubscribeError,
  useRequest,
  useKiteStatus,
} from "./hooks";
