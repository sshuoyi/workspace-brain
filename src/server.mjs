import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CodexAppServer } from "./codex-app-server.mjs";
import { buildContext, getContextCandidates } from "./context-resolver.mjs";
import { findProject, findRepository, loadRegistry, validateProjectInput } from "./registry.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDirectory = path.resolve(__dirname, "../public");
const host = "127.0.0.1";
const port = Number.parseInt(process.env.WORKSPACE_BRAIN_PORT || "4317", 10);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("WORKSPACE_BRAIN_PORT must be between 1024 and 65535.");
const origin = `http://${host}:${port}`;
const authToken = randomBytes(32).toString("hex");
const registry = await loadRegistry();
const activeSessions = new Map();
let saveQueue = Promise.resolve();

function persistRegistry() {
  saveQueue = saveQueue.then(() => registry.save());
  return saveQueue;
}

function json(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

function sendEvent(response, event) {
  if (!response.destroyed) response.write(`data: ${JSON.stringify(event)}\n\n`);
}

function emit(session, type, data = {}) {
  const event = { id: ++session.sequence, type, at: new Date().toISOString(), data };
  session.events.push(event);
  if (session.events.length > 500) session.events.shift();
  for (const response of session.sinks) sendEvent(response, event);
  return event;
}

function summarizeItem(item) {
  if (!item || typeof item !== "object") return { type: "activity" };
  const summary = { type: item.type || "activity" };
  if (typeof item.title === "string") summary.title = item.title.slice(0, 300);
  if (typeof item.command === "string") summary.command = item.command.slice(0, 1_000);
  if (typeof item.status === "string") summary.status = item.status;
  if (typeof item.exitCode === "number") summary.exitCode = item.exitCode;
  if (Array.isArray(item.command)) summary.command = item.command.join(" ").slice(0, 1_000);
  if (typeof item.filePath === "string") summary.filePath = item.filePath;
  if (typeof item.path === "string") summary.filePath = item.path;
  return summary;
}

function wireRuntime(session, client) {
  client.on("notification", message => {
    const params = message.params || {};
    switch (message.method) {
      case "turn/started":
        session.activeTurnId = params.turn?.id || params.turnId || session.activeTurnId;
        emit(session, "turn-started", { turnId: session.activeTurnId || null });
        break;
      case "turn/completed":
        session.activeTurnId = null;
        emit(session, "turn-completed", { status: params.turn?.status || params.status || "completed" });
        break;
      case "item/agentMessage/delta":
        emit(session, "assistant-delta", { text: String(params.delta || "") });
        break;
      case "item/started":
        emit(session, "activity", summarizeItem(params.item));
        break;
      case "item/completed":
        emit(session, "activity-completed", summarizeItem(params.item));
        break;
      case "error":
        emit(session, "runtime-error", { message: params.error?.message || "Codex reported a runtime error." });
        break;
      default:
        if (/approval|elicitation/i.test(message.method)) {
          emit(session, "runtime-notice", { message: "Codex sent an interaction request the console does not yet support." });
        }
    }
  });

  client.on("server-request", message => {
    const requestKey = String(message.id);
    const supported = new Set([
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
      "applyPatchApproval"
    ]);
    if (!supported.has(message.method)) {
      client.respondError(message.id, -32601, "This console does not support the requested interaction.");
      emit(session, "runtime-notice", { message: `Unsupported Codex request: ${message.method}` });
      return;
    }
    const pending = { id: message.id, method: message.method, params: message.params || {} };
    session.pendingApprovals.set(requestKey, pending);
    const params = pending.params;
    const fileChanges = params.fileChanges && typeof params.fileChanges === "object"
      ? Object.entries(params.fileChanges).map(([filePath, change]) => {
        const kind = change?.type || "change";
        const diff = change?.unified_diff || change?.content || "";
        return `${kind.toUpperCase()} ${filePath}\n${String(diff).slice(0, 1_600)}`;
      }).join("\n\n").slice(0, 7_000)
      : "";
    emit(session, "approval-request", {
      requestKey,
      method: message.method,
      title: message.method.includes("commandExecution") ? "Command approval requested" : "File change approval requested",
      command: typeof params.command === "string" ? params.command : "",
      changeSummary: fileChanges,
      reason: typeof params.reason === "string" ? params.reason : "",
      cwd: typeof params.cwd === "string" ? params.cwd : "",
      grantRoot: typeof params.grantRoot === "string" ? params.grantRoot : "",
      itemId: params.itemId || params.callId || "",
      availableDecisions: Array.isArray(params.availableDecisions) ? params.availableDecisions : null
    });
  });

  client.on("protocol-error", error => emit(session, "runtime-error", error));
  client.on("closed", details => {
    session.activeTurnId = null;
    session.connected = false;
    activeSessions.delete(session.id);
    emit(session, "runtime-closed", { code: details.code, signal: details.signal });
  });
}

function activeSessionFromUrl(pathname) {
  const match = pathname.match(/^\/api\/sessions\/([a-f0-9-]+)(?:\/(events|turn|interrupt|approval|close|resume))?$/);
  if (!match) return null;
  return { id: match[1], action: match[2] || "" };
}

function projectSessionSummary(record) {
  return {
    id: record.id,
    projectId: record.projectId,
    repositoryId: record.repositoryId,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt || record.createdAt,
    contextCount: record.contextFiles?.length || 0,
    active: activeSessions.has(record.id)
  };
}

async function readJson(request) {
  if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) throw new Error("Send a JSON request body.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error("Request body is too large.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("Request body must be valid JSON."); }
}

function checkBrowserRequest(request, mutation = false) {
  if (request.headers.host !== `${host}:${port}`) return "Use the local console URL printed by the server.";
  const requestOrigin = request.headers.origin;
  if (requestOrigin && requestOrigin !== origin) return "Cross-origin requests are not allowed.";
  if (request.headers["sec-fetch-site"] === "cross-site") return "Cross-site requests are not allowed.";
  if (mutation) {
    if (requestOrigin !== origin) return "The request origin could not be verified. Reload the local console.";
    if (request.headers.authorization !== `Bearer ${authToken}`) return "The local console token is missing or expired. Reload the page.";
  }
  return null;
}

async function serveStatic(request, response, pathname) {
  const assets = new Map([
    ["/", ["index.html", "text/html; charset=utf-8"]],
    ["/app.css", ["app.css", "text/css; charset=utf-8"]],
    ["/app.js", ["app.js", "text/javascript; charset=utf-8"]]
  ]);
  const asset = assets.get(pathname);
  if (!asset) return false;
  const [fileName, contentType] = asset;
  let content = await readFile(path.join(publicDirectory, fileName));
  if (fileName === "index.html") content = Buffer.from(content.toString("utf8").replace("__WORKSPACE_BRAIN_TOKEN__", authToken));
  response.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": fileName === "index.html" ? "no-store" : "public, max-age=300",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer"
  });
  response.end(content);
  return true;
}

function createLiveSession(record, client) {
  const session = {
    id: record.id,
    record,
    client,
    sequence: 0,
    events: [],
    sinks: new Set(),
    pendingApprovals: new Map(),
    activeTurnId: null,
    connected: true
  };
  wireRuntime(session, client);
  return session;
}

async function openRuntimeSession(record, project, repository, context, resume = false) {
  const client = new CodexAppServer({ cwd: repository.root });
  const live = createLiveSession(record, client);
  try {
    await client.start();
    if (resume) {
      const resumed = await client.request("thread/resume", {
        threadId: record.threadId,
        cwd: repository.root,
        developerInstructions: context.instructions,
        includeTurns: true
      });
      const turns = resumed?.thread?.turns || [];
      if (turns.length) emit(live, "history", { turns });
      emit(live, "session-resumed", { message: "Codex conversation reconnected." });
    } else {
      const started = await client.request("thread/start", {
        cwd: repository.root,
        developerInstructions: context.instructions
      });
      const threadId = started?.thread?.id || started?.threadId;
      if (!threadId) throw new Error("Codex did not return a thread ID.");
      record.threadId = threadId;
    }
    live.connected = true;
    activeSessions.set(record.id, live);
    return live;
  } catch (error) {
    client.close();
    throw error;
  }
}

async function handleApi(request, response, url) {
  const mutation = request.method !== "GET" && request.method !== "HEAD";
  const denied = checkBrowserRequest(request, mutation);
  if (denied) return json(response, 403, { error: denied });

  if (request.method === "GET" && url.pathname === "/api/registry") {
    return json(response, 200, {
      projects: registry.data.projects,
      sessions: registry.data.sessions.slice().sort((a, b) => String(b.lastUsedAt || b.createdAt).localeCompare(String(a.lastUsedAt || a.createdAt))).map(projectSessionSummary)
    });
  }

  if (request.method === "POST" && url.pathname === "/api/projects") {
    const project = await validateProjectInput(await readJson(request));
    const index = registry.data.projects.findIndex(item => item.id === project.id);
    if (index >= 0 && registry.data.sessions.some(item => item.projectId === project.id && activeSessions.has(item.id))) {
      return json(response, 409, { error: "Close the project's active Codex sessions before changing its directory registration." });
    }
    if (index >= 0) registry.data.projects[index] = project;
    else registry.data.projects.push(project);
    await persistRegistry();
    return json(response, 200, { project });
  }

  const projectDelete = url.pathname.match(/^\/api\/projects\/([a-z0-9._-]+)$/);
  if (request.method === "DELETE" && projectDelete) {
    const projectId = projectDelete[1];
    if (registry.data.sessions.some(item => item.projectId === projectId && activeSessions.has(item.id))) {
      return json(response, 409, { error: "Close its active Codex sessions before removing this registration." });
    }
    registry.data.projects = registry.data.projects.filter(item => item.id !== projectId);
    await persistRegistry();
    return json(response, 200, { removed: projectId });
  }

  if (request.method === "GET" && url.pathname === "/api/context/candidates") {
    const project = findProject(registry, url.searchParams.get("projectId"));
    const repository = findRepository(project, url.searchParams.get("repositoryId"));
    if (!project || !repository) return json(response, 404, { error: "Choose a registered project and repository." });
    return json(response, 200, await getContextCandidates(project, repository, url.searchParams.get("task") || ""));
  }

  if (request.method === "POST" && url.pathname === "/api/sessions") {
    const body = await readJson(request);
    const task = String(body.task || "").trim();
    if (!task || task.length > 20_000) return json(response, 400, { error: "Describe a task in 1–20,000 characters." });
    const project = findProject(registry, body.projectId);
    const repository = findRepository(project, body.repositoryId);
    if (!project || !repository) return json(response, 404, { error: "Choose a registered project and repository." });
    const context = await buildContext(project, repository, body.contextFiles || []);
    const record = {
      id: randomUUID(),
      projectId: project.id,
      repositoryId: repository.id,
      threadId: "",
      repositoryRoot: repository.root,
      contextFiles: context.sources.map(source => source.path),
      contextHashes: context.sources.map(source => ({ path: source.path, sha256: source.sha256 })),
      contextHash: context.contextHash,
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString()
    };
    const live = await openRuntimeSession(record, project, repository, context);
    registry.data.sessions.unshift(record);
    registry.data.sessions = registry.data.sessions.slice(0, 100);
    await persistRegistry();
    emit(live, "session-started", {
      project: project.name,
      repository: repository.name,
      platform: repository.platform,
      contextSources: context.sources.map(({ path: sourcePath, sha256, characters }) => ({ path: sourcePath, sha256, characters })),
      contextHash: context.contextHash
    });
    try {
      const turn = await live.client.request("turn/start", {
        threadId: record.threadId,
        input: [{ type: "text", text: task }]
      });
      live.activeTurnId = turn?.turn?.id || turn?.turnId || live.activeTurnId;
      emit(live, "turn-submitted", { turnId: live.activeTurnId || null });
    } catch (error) {
      emit(live, "runtime-error", { message: error.message });
    }
    return json(response, 201, { session: projectSessionSummary(record) });
  }

  const sessionRoute = activeSessionFromUrl(url.pathname);
  if (sessionRoute) {
    const record = registry.data.sessions.find(item => item.id === sessionRoute.id);
    if (!record) return json(response, 404, { error: "Session not found." });
    const live = activeSessions.get(record.id);

    if (request.method === "GET" && sessionRoute.action === "events") {
      if (!live) return json(response, 409, { error: "Resume this session before opening its event stream." });
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff"
      });
      response.write("retry: 1500\n\n");
      for (const event of live.events) sendEvent(response, event);
      live.sinks.add(response);
      const heartbeat = setInterval(() => { if (!response.destroyed) response.write(": keepalive\n\n"); }, 20_000);
      request.on("close", () => { clearInterval(heartbeat); live.sinks.delete(response); });
      return;
    }

    if (request.method === "POST" && sessionRoute.action === "resume") {
      if (live?.connected) return json(response, 409, { error: "This session is already active." });
      const project = findProject(registry, record.projectId);
      const repository = findRepository(project, record.repositoryId);
      if (!project || !repository) return json(response, 409, { error: "Its project or repository is no longer registered." });
      if (repository.root !== record.repositoryRoot) return json(response, 409, { error: "The registered repository path changed. Start a fresh session to use the new path." });
      const context = await buildContext(project, repository, record.contextFiles || []);
      if (context.contextHash !== record.contextHash) return json(response, 409, { error: "Project context changed since this session started. Start a fresh session to load the updated knowledge." });
      const resumed = await openRuntimeSession(record, project, repository, context, true);
      record.lastUsedAt = new Date().toISOString();
      await persistRegistry();
      return json(response, 200, { session: projectSessionSummary(record), resumed: true });
    }

    if (request.method === "POST" && sessionRoute.action === "turn") {
      if (!live?.connected) return json(response, 409, { error: "Resume this Codex session first." });
      const body = await readJson(request);
      const text = String(body.text || "").trim();
      if (!text || text.length > 20_000) return json(response, 400, { error: "Message must be 1–20,000 characters." });
      const turn = await live.client.request("turn/start", { threadId: record.threadId, input: [{ type: "text", text }] });
      live.activeTurnId = turn?.turn?.id || turn?.turnId || live.activeTurnId;
      record.lastUsedAt = new Date().toISOString();
      await persistRegistry();
      return json(response, 200, { accepted: true });
    }

    if (request.method === "POST" && sessionRoute.action === "interrupt") {
      if (!live?.connected || !live.activeTurnId) return json(response, 409, { error: "There is no active turn to interrupt." });
      await live.client.request("turn/interrupt", { threadId: record.threadId, turnId: live.activeTurnId });
      return json(response, 200, { interrupted: true });
    }

    if (request.method === "POST" && sessionRoute.action === "approval") {
      if (!live?.connected) return json(response, 409, { error: "This Codex session is not connected." });
      const body = await readJson(request);
      const key = String(body.requestKey || "");
      const pending = live.pendingApprovals.get(key);
      const decision = String(body.decision || "");
      if (!pending) return json(response, 404, { error: "This approval request is no longer pending." });
      if (!["accept", "decline", "cancel"].includes(decision)) return json(response, 400, { error: "Choose accept, decline or cancel." });
      const choices = Array.isArray(pending.params.availableDecisions) ? pending.params.availableDecisions : null;
      if (choices && !choices.includes(decision)) return json(response, 400, { error: "Codex does not offer that decision for this request." });
      const responseDecision = pending.method === "applyPatchApproval"
        ? (decision === "accept" ? "approved" : "abort")
        : decision;
      live.client.respond(pending.id, { decision: responseDecision });
      live.pendingApprovals.delete(key);
      emit(live, "approval-resolved", { requestKey: key, decision });
      return json(response, 200, { resolved: true });
    }

    if (request.method === "POST" && sessionRoute.action === "close") {
      if (live) {
        activeSessions.delete(record.id);
        for (const sink of live.sinks) sink.end();
        live.sinks.clear();
        live.client.close();
      }
      record.lastUsedAt = new Date().toISOString();
      await persistRegistry();
      return json(response, 200, { closed: true });
    }
  }

  return json(response, 404, { error: "Route not found." });
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", origin);
    if (request.method === "GET" && await serveStatic(request, response, url.pathname)) return;
    if (url.pathname.startsWith("/api/")) return await handleApi(request, response, url);
    json(response, 404, { error: "Not found." });
  } catch (error) {
    if (response.headersSent) {
      response.end();
      return;
    }
    json(response, 400, { error: error.message || "The request could not be completed." });
  }
});

server.listen(port, host, () => {
  console.log(`Workspace Brain Console: ${origin}`);
  console.log(`Local project registry: ${registry.filePath}`);
  console.log("Press Ctrl+C to stop the console.");
});

function shutdown() {
  for (const live of activeSessions.values()) {
    for (const sink of live.sinks) sink.end();
    live.client.close();
  }
  activeSessions.clear();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3_000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
