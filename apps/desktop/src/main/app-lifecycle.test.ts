import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import type { App, AutoUpdater, BrowserWindow } from "electron";
import { runDesktopApp } from "./app-lifecycle.js";

class TestWindow extends EventEmitter {
  visible = false;
  minimized = false;
  focused = 0;
  isDestroyed() { return false; }
  isVisible() { return this.visible; }
  isMinimized() { return this.minimized; }
  restore() { this.minimized = false; }
  show() { this.visible = true; }
  focus() { this.focused++; }
  hide() { this.visible = false; }
  close() {
    const event = new Event("close", { cancelable: true });
    this.emit("close", event);
    if (!event.defaultPrevented) this.emit("closed");
    return event.defaultPrevented;
  }
}

async function launch(primary = true) {
  const windows: TestWindow[] = [];
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => primary,
    whenReady: async () => {},
    isHidden: () => false,
    initialized: 0,
    disposed: 0,
    exited: false,
    quit() {
      const event = new Event("before-quit", { cancelable: true });
      app.emit("before-quit", event);
      if (event.defaultPrevented) return;
      this.exited = true;
      app.emit("quit");
    },
  });
  const updater = new EventEmitter();
  await runDesktopApp(app as unknown as App, updater as AutoUpdater, async () => {
    app.initialized++;
    app.emit("second-instance");
    return {
      createWindow() {
        const window = new TestWindow();
        windows.push(window);
        return window as unknown as BrowserWindow;
      },
      async dispose() { app.disposed++; },
    };
  });
  return { app, windows, updater };
}

test("a second process quits before desktop initialization", async () => {
  const { app, windows } = await launch(false);
  assert.equal(app.exited, true);
  assert.equal(app.initialized, 0);
  assert.equal(windows.length, 0);
});

test("launches during startup, in foreground, minimized and hidden reuse the same window", async () => {
  const { app, windows } = await launch();
  const [window] = windows;
  app.emit("second-instance");
  assert.equal(window.visible, false);
  window.emit("ready-to-show");
  assert.equal(window.visible, true);
  app.emit("second-instance");
  assert.equal(window.focused, 2);
  window.minimized = true;
  app.emit("second-instance");
  assert.equal(window.minimized, false);
  assert.equal(window.close(), true);
  assert.equal(window.visible, false);
  assert.equal(app.disposed, 0);
  assert.equal(app.exited, false);
  app.emit("second-instance");
  assert.equal(window.visible, true);
  assert.equal(window.focused, 4);
  assert.equal(windows.length, 1);
});

test("activation reopens a hidden window and replaces a destroyed one only once", async () => {
  const { app, windows } = await launch();
  const [window] = windows;
  window.close();
  window.emit("ready-to-show");
  assert.equal(window.visible, false);
  app.emit("activate");
  assert.equal(window.visible, true);
  window.emit("closed");
  app.emit("window-all-closed");
  assert.equal(app.exited, false);
  app.emit("second-instance");
  app.emit("activate");
  windows[1].emit("ready-to-show");
  assert.equal(windows[1].visible, true);
  assert.equal(windows.length, 2);
  assert.equal(app.initialized, 1);
});

test("explicit quit disposes once, ignores wake-ups and allows the window to close", async () => {
  const { app, windows } = await launch();
  const [window] = windows;
  window.emit("ready-to-show");
  window.close();
  const exited = once(app, "quit");
  app.quit();
  app.quit();
  app.emit("second-instance");
  assert.equal(app.exited, false);
  assert.equal(window.visible, false);
  await exited;
  assert.equal(app.disposed, 1);
  assert.equal(window.close(), false);
});

test("an update can close the window before before-quit and still dispose the session", async () => {
  const { app, windows, updater } = await launch();
  updater.emit("before-quit-for-update");
  assert.equal(windows[0].close(), false);
  app.emit("activate");
  assert.equal(windows.length, 1);
  const exited = once(app, "quit");
  app.quit();
  await exited;
  assert.equal(app.disposed, 1);
});
