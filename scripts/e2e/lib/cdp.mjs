// Minimal headless-Chrome driver over the DevTools protocol (Node 22+: built-in WebSocket and fetch; nothing to
// install). Each persona gets its own browser context (separate cookies and localStorage), like a separate browser.
// Chrome: E2E_CHROME, or the usual install location for this platform.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const CHROME = process.env.E2E_CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((p) => existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ port = Number(process.env.E2E_CHROME_PORT ?? 9333), profileRoot } = {}) {
  if (!CHROME) throw new Error("Chrome not found: set E2E_CHROME to its executable");
  const userDataDir = mkdtempSync(path.join(profileRoot ?? tmpdir(), "chrome-"));
  const proc = spawn(CHROME, [
    "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
    "--disable-background-networking", "--disable-component-update", "--window-size=1280,900", "about:blank",
  ], { stdio: "ignore" });
  let wsUrl;
  for (let i = 0; i < 300 && !wsUrl; i++) {
    try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; }
    catch { await sleep(200); }
  }
  if (!wsUrl) throw new Error("Chrome did not start");
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? rej(new Error(`${msg.error.message} ${msg.error.data ?? ""}`)) : res(msg.result);
    } else for (const l of listeners) l(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const mid = ++id; pending.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  async function context(name, { mobile = false } = {}) {
    const { browserContextId } = await send("Target.createBrowserContext", { disposeOnDetach: true });
    const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const s = (method, params) => send(method, params, sessionId);
    const consoleErrors = [];
    const failed = [];
    const requests = [];
    const dialogs = [];
    listeners.add((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Page.javascriptDialogOpening") {
        dialogs.push(msg.params.message);
        void send("Page.handleJavaScriptDialog", { accept: true }, sessionId).catch(() => {});
      }
      if (msg.method === "Runtime.exceptionThrown") consoleErrors.push(msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text);
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
      if (msg.method === "Network.requestWillBeSent" && /\/(api|media)\//.test(msg.params.request.url)) requests.push({ url: msg.params.request.url.split("?")[0], method: msg.params.request.method, auth: Object.keys(msg.params.request.headers).some((h) => h.toLowerCase() === "authorization") });
      if (msg.method === "Network.responseReceived" && msg.params.response.status >= 400) failed.push(`${msg.params.response.status} ${msg.params.response.url}`);
    });
    await s("Page.enable"); await s("Runtime.enable"); await s("Network.enable");
    if (mobile) {
      await s("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
      await s("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await s("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
    }
    const page = {
      name, consoleErrors, failed, requests, dialogs,
      // Fills the control whose <label> text is exactly `label` (Field ids come from useId and contain colons).
      async fillLabel(label, value) {
        const find = `[...document.querySelectorAll('label')].find((l) => l.textContent.trim() === ${JSON.stringify(label)} && l.htmlFor && document.getElementById(l.htmlFor))`;
        await page.waitFor(find);
        await page.eval(`(() => { const el = document.getElementById((${find}).htmlFor);
          const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
          setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      },
      async eval(expr) {
        const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(`${name}: eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
        return r.result.value;
      },
      async goto(url) { await s("Page.navigate", { url }); await sleep(300); await page.waitFor("document.readyState === 'complete'"); },
      async waitFor(expr, ms = 20000) {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          try { if (await page.eval(`!!(${expr})`)) return true; } catch { /* navigating */ }
          await sleep(200);
        }
        const where = String(await page.eval("location.origin + location.pathname").catch(() => "?"));
        const body = String(await page.eval("document.body ? document.body.innerText.slice(0, 600) : ''").catch(() => "")).replace(/\s+/g, " ");
        throw new Error(`${name}: timed out waiting for ${expr.slice(0, 120)} at ${where} | page: ${body}`);
      },
      async waitText(text, ms) { return page.waitFor(`document.body && document.body.innerText.includes(${JSON.stringify(text)})`, ms); },
      async fill(selector, value) {
        await page.waitFor(`document.querySelector(${JSON.stringify(selector)})`);
        await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
          const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
          setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      },
      async click(selector) {
        await page.waitFor(`document.querySelector(${JSON.stringify(selector)})`);
        await page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
      },
      async clickText(tag, text) {
        const sel = `[...document.querySelectorAll(${JSON.stringify(tag)})].find((e) => e.innerText.trim().includes(${JSON.stringify(text)}) && !e.disabled)`;
        await page.waitFor(sel);
        await page.eval(`${sel}.click()`);
      },
      async setFiles(selector, files) {
        // A re-render between finding the input and setting its files invalidates the node id: look it up again.
        for (let attempt = 1; ; attempt++) {
          await page.waitFor(`document.querySelector(${JSON.stringify(selector)})`);
          try {
            const { root } = await s("DOM.getDocument", { depth: -1, pierce: true });
            const { nodeId } = await s("DOM.querySelector", { nodeId: root.nodeId, selector });
            await s("DOM.setFileInputFiles", { nodeId, files });
            return;
          } catch (e) {
            if (attempt >= 5 || !/node with given id|No node/i.test(String(e?.message ?? e))) throw e;
            await sleep(300);
          }
        }
      },
      // Focuses the element and types like a keyboard (Input.insertText), for third-party forms such as Stripe Checkout.
      async type(selector, text) {
        await page.waitFor(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.offsetParent !== null; })()`);
        await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'center' }); e.focus(); if ('select' in e) e.select(); })()`);
        await s("Input.insertText", { text });
      },
      // A trusted mouse click at the element's centre (Input.dispatchMouseEvent), for pages that ignore element.click().
      async realClick(selector) {
        await page.waitFor(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e && e.offsetParent !== null; })()`);
        const where = `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const top = document.elementFromPoint(x, y); return { x, y, covered: !(top && (top === e || e.contains(top))), by: top ? (top.tagName + '.' + String(top.className).slice(0, 40)) : 'none' }; })()`;
        let pos = await page.eval(where);
        for (let i = 0; i < 3 && pos.covered; i++) { // something (an autocomplete list, a popover) sits over it: dismiss and retry
          await page.pressKey("Escape");
          await new Promise((r) => setTimeout(r, 500));
          pos = await page.eval(where);
        }
        page.lastClickCoveredBy = pos.covered ? pos.by : null;
        const { x, y } = pos;
        await s("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await s("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await s("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      },
      // Trusted click on the first visible element of `tags` whose text (or aria-label) includes `text`.
      async realClickText(tags, text, ms = 20000) {
        const find = `[...document.querySelectorAll(${JSON.stringify(tags)})].find((e) => e.offsetParent !== null && !e.disabled && ((e.innerText || '') + ' ' + (e.getAttribute('aria-label') || '')).includes(${JSON.stringify(text)}))`;
        await page.waitFor(find, ms);
        await page.eval(`(() => { document.querySelectorAll('[data-cdp-target]').forEach((e) => e.removeAttribute('data-cdp-target')); (${find}).setAttribute('data-cdp-target', '1'); })()`);
        await page.realClick('[data-cdp-target="1"]');
      },
      async pressKey(key) {
        const codes = { Escape: 27, Enter: 13, Tab: 9 };
        await s("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: codes[key] ?? 0 });
        await s("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: codes[key] ?? 0 });
      },
      async pressEnter() {
        await s("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
        await s("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      },
      async viewport(width, height, mobile = false) {
        await s("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
      },
      text() { return page.eval("document.body.innerText"); },
      url() { return page.eval("location.href"); },
      async shot(file) { const { data } = await s("Page.captureScreenshot", { format: "png" }); writeFileSync(file, Buffer.from(data, "base64")); },
      // Bearer token of the signed-in Supabase session in this context, if any (for API checks as this persona).
      token() { return page.eval(`(() => { for (const k of Object.keys(localStorage)) if (/^sb-.*-auth-token$/.test(k)) { try { return JSON.parse(localStorage.getItem(k)).access_token; } catch {} } return null; })()`); },
      async close() { await send("Target.disposeBrowserContext", { browserContextId }).catch(() => {}); },
    };
    return page;
  }

  return {
    context,
    async close() {
      try { await send("Browser.close"); } catch {}
      ws.close(); proc.kill();
      await sleep(500);
      try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* Chrome may still hold a file; the OS tmp cleans it */ }
    },
  };
}
