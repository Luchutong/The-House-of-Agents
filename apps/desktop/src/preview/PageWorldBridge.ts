import { contextBridge } from "electron";

import { installPageWorld, type PageWorldHost } from "./PageWorld.ts";

const host: PageWorldHost = {};

/** Installed before any page script runs; calls cross into the page's world and back. */
export const pageWorld: ReturnType<typeof installPageWorld> = contextBridge.executeInMainWorld({
  func: installPageWorld,
  args: [host],
});
