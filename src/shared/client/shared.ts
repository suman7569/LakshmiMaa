import { createPageClient } from "./pageClient";
import { TickStore } from "./tickStore";

/** The one client of this page. Creating it does not connect. */
export const client = createPageClient();
export const tickStore = new TickStore(client);
