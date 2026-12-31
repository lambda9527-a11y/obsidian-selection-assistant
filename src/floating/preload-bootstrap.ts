import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export const FLOATING_PRELOAD_CJS_SOURCE = `"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fcBridge", {
\tsendAction(payload) {
\t\tipcRenderer.send("fc-action", payload);
\t},
\tonRender(callback) {
\t\tipcRenderer.on("fc-render", (_event, state) => {
\t\t\tcallback(state);
\t\t});
\t},
});
`;

/**
 * Ensures `floating-preload.cjs` exists on disk inside the plugin folder so 3-file manual/BRAT
 * installs still support desktop floating BrowserWindows without degrading to the Right Sidebar.
 */
export function ensureFloatingPreloadFile(preloadPath: string): boolean {
	const clean = preloadPath.trim();
	if (!clean) return false;
	try {
		if (existsSync(clean) && statSync(clean).size > 0) {
			return true;
		}
		mkdirSync(path.dirname(clean), { recursive: true });
		writeFileSync(clean, FLOATING_PRELOAD_CJS_SOURCE, "utf8");
		return existsSync(clean);
	} catch {
		return existsSync(clean);
	}
}
