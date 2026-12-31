"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fcBridge", {
	sendAction(payload) {
		ipcRenderer.send("fc-action", payload);
	},
	onRender(callback) {
		ipcRenderer.on("fc-render", (_event, state) => {
			callback(state);
		});
	},
});
