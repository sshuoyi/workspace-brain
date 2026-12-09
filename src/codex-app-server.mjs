import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

export class CodexAppServer extends EventEmitter {
  constructor({ cwd }) {
    super();
    this.cwd = cwd;
    this.child = null;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }

  async start() {
    const executable = process.env.CODEX_BIN || "codex";
    this.child = spawn(executable, ["app-server", "--stdio"], {
      cwd: this.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      // npm-installed Codex on Windows is commonly exposed through a .cmd shim.
      // Arguments here are fixed; no task text or paths enter the shell command.
      shell: process.platform === "win32"
    });

    await new Promise((resolve, reject) => {
      const onError = error => { cleanup(); reject(new Error(`Could not start Codex App Server: ${error.message}`)); };
      const onSpawn = () => { cleanup(); resolve(); };
      const cleanup = () => {
        this.child.off("error", onError);
        this.child.off("spawn", onSpawn);
      };
      this.child.once("error", onError);
      this.child.once("spawn", onSpawn);
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", chunk => this.#receive(chunk));
    this.child.stderr.resume();
    this.child.on("error", error => this.#failPending(new Error(`Codex App Server stopped: ${error.message}`)));
    this.child.on("close", (code, signal) => {
      this.closed = true;
      this.#failPending(new Error(`Codex App Server closed (${signal || code || "unknown"}).`));
      this.emit("closed", { code, signal });
    });

    await this.request("initialize", {
      clientInfo: { name: "workspace-brain", title: "Workspace Brain Console", version: "0.1.0" },
      capabilities: { experimentalApi: true, requiredHumanApproval: true }
    });
    this.notify("initialized", {});
  }

  request(method, params = {}, timeoutMs = 30_000) {
    if (this.closed || !this.child?.stdin?.writable) return Promise.reject(new Error("Codex App Server is not running."));
    const id = this.nextId++;
    const message = `${JSON.stringify({ id, method, params })}\n`;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex App Server timed out while handling ${method}.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout, method });
      this.child.stdin.write(message, error => {
        if (error) {
          clearTimeout(timeout);
          this.pending.delete(id);
          reject(new Error(`Could not send ${method} to Codex App Server.`));
        }
      });
    });
  }

  notify(method, params = {}) {
    if (this.closed || !this.child?.stdin?.writable) throw new Error("Codex App Server is not running.");
    this.child.stdin.write(`${JSON.stringify({ method, params })}\n`);
  }

  respond(id, result) {
    if (this.closed || !this.child?.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify({ id, result })}\n`);
  }

  respondError(id, code, message) {
    if (this.closed || !this.child?.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify({ id, error: { code, message } })}\n`);
  }

  #receive(chunk) {
    this.buffer += chunk;
    if (this.buffer.length > 4_000_000) {
      this.#failPending(new Error("Codex App Server sent an oversized message."));
      this.close();
      return;
    }
    let newline;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch {
        this.emit("protocol-error", { message: "Codex App Server returned an invalid JSON message." });
        continue;
      }

      if (message.method && Object.hasOwn(message, "id")) {
        this.emit("server-request", message);
        continue;
      }
      if (Object.hasOwn(message, "id")) {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        clearTimeout(pending.timeout);
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message || `${pending.method} failed.`));
        else pending.resolve(message.result);
        continue;
      }
      if (message.method) this.emit("notification", message);
    }
  }

  #failPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  close() {
    if (this.closed) return;
    this.child?.stdin?.end();
    const child = this.child;
    const timer = setTimeout(() => {
      if (child && child.exitCode === null) child.kill();
    }, 2_000);
    timer.unref();
  }
}
