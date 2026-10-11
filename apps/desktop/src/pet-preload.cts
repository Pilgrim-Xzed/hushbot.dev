/**
 * The pet window's preload, and the only preload in the app. Sandboxed, so it
 * is CommonJS and cannot require local files: the channel literals mirror
 * PET_CHANNELS in pet.ts (a test keeps them equal). It exposes fire-and-forget
 * calls and never ipcRenderer itself; main validates the sender and every
 * argument. No message text crosses this bridge.
 */

import electron = require("electron");

electron.contextBridge.exposeInMainWorld("hushPet", {
  resize: (width: number, height: number) => electron.ipcRenderer.send("pet:resize", width, height),
  open: (intent: unknown) => electron.ipcRenderer.send("pet:open", intent),
  dragBy: (dx: number, dy: number) => electron.ipcRenderer.send("pet:drag", dx, dy),
  dragEnd: () => electron.ipcRenderer.send("pet:drag-end"),
  resetPosition: () => electron.ipcRenderer.send("pet:reset"),
  prepareConnection: (): Promise<void> => electron.ipcRenderer.invoke("pet:prepare-connection"),
});
