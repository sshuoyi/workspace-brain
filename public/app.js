const $ = selector => document.querySelector(selector);
const token = document.querySelector('meta[name="workspace-brain-token"]').content;
const state = {
  projects: [],
  sessions: [],
  projectId: "",
  repositoryId: "",
  candidates: [],
  contextLimits: { maxFiles: 12, maxFileCharacters: 18_000, maxTotalCharacters: 48_000 },
  currentSessionId: "",
  eventSource: null,
  lastEventId: 0,
  contextRequestId: 0,
  assistantNode: null,
  contextTimer: null,
  editingProjectId: ""
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  const result = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function showToast(message, isError = false) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("visible");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("visible"), 3800);
}

function currentProject() { return state.projects.find(item => item.id === state.projectId); }
function currentRepository() { return currentProject()?.repositories.find(item => item.id === state.repositoryId); }

function toggleViews() {
  const hasProjects = state.projects.length > 0;
  $("#welcomeView").classList.toggle("hidden", hasProjects);
  $("#workspaceView").classList.toggle("hidden", !hasProjects);
  if (hasProjects) updateWorkspaceHeader();
}

function updateWorkspaceHeader() {
  const project = currentProject();
  const repository = currentRepository();
  $("#projectBreadcrumb").textContent = project?.name || "项目";
  $("#workspaceTitle").textContent = project?.name || "选择一个工作区";
  $("#workspaceSubtitle").textContent = repository
    ? `${repository.platform.toUpperCase()} · ${repository.name} · 在所选仓库中启动 Codex。`
    : "选择代码仓库并描述本次工作。";
  $("#repositoryPath").textContent = repository?.root || "尚未选择仓库";
  $("#editProjectButton").disabled = !project;
  $("#removeProjectButton").disabled = !project;
  renderProjectSelect();
  renderRepositorySelect();
  renderProjectList();
}

function renderProjectList() {
  const list = $("#projectList");
  list.replaceChildren();
  for (const project of state.projects) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `project-item${project.id === state.projectId ? " selected" : ""}`;
    const glyph = document.createElement("span");
    glyph.className = "project-glyph";
    glyph.textContent = project.name.slice(0, 1).toUpperCase();
    const label = document.createElement("span");
    label.className = "project-label";
    label.textContent = project.name;
    const count = document.createElement("span");
    count.className = "project-repo-count";
    count.textContent = String(project.repositories.length);
    button.append(glyph, label, count);
    button.addEventListener("click", () => selectProject(project.id));
    list.append(button);
  }
}

function renderProjectSelect() {
  const select = $("#projectSelect");
  select.replaceChildren();
  for (const project of state.projects) {
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = project.name;
    option.selected = project.id === state.projectId;
    select.append(option);
  }
}

function renderRepositorySelect() {
  const select = $("#repositorySelect");
  select.replaceChildren();
  const repositories = currentProject()?.repositories || [];
  for (const repository of repositories) {
    const option = document.createElement("option");
    option.value = repository.id;
    option.textContent = `${repository.platform.toUpperCase()} · ${repository.name}`;
    option.selected = repository.id === state.repositoryId;
    select.append(option);
  }
  select.disabled = repositories.length === 0;
}

async function selectProject(projectId, preferredRepositoryId = "") {
  const project = state.projects.find(item => item.id === projectId);
  const nextRepositoryId = project?.repositories.some(repo => repo.id === preferredRepositoryId)
    ? preferredRepositoryId
    : (project?.repositories[0]?.id || "");
  if (state.projectId !== projectId || state.repositoryId !== nextRepositoryId) {
    state.candidates = [];
    $("#contextList").replaceChildren();
  }
  state.projectId = projectId;
  state.repositoryId = nextRepositoryId;
  updateWorkspaceHeader();
  await loadContextCandidates();
}

async function loadRegistry() {
  try {
    const result = await api("/api/registry");
    state.projects = result.projects || [];
    state.sessions = result.sessions || [];
    if (!state.projects.some(project => project.id === state.projectId)) {
      state.projectId = state.projects[0]?.id || "";
      state.repositoryId = currentProject()?.repositories[0]?.id || "";
    }
    if (!currentProject()?.repositories.some(repo => repo.id === state.repositoryId)) {
      state.repositoryId = currentProject()?.repositories[0]?.id || "";
    }
    toggleViews();
    renderProjectList();
    renderSessionList();
    await loadContextCandidates();
  } catch (error) {
    showToast(error.message, true);
  }
}

async function loadContextCandidates() {
  const requestId = ++state.contextRequestId;
  const project = currentProject();
  const repository = currentRepository();
  const list = $("#contextList");
  if (!project || !repository) {
    list.innerHTML = '<div class="context-empty">先选择项目和代码仓库</div>';
    state.candidates = [];
    state.contextLimits = { maxFiles: 12, maxFileCharacters: 18_000, maxTotalCharacters: 48_000 };
    updateContextSummary();
    updateLaunchButton();
    return;
  }
  const previousSelection = new Map([...document.querySelectorAll(".context-checkbox")].map(input => [input.value, input.checked]));
  list.innerHTML = '<div class="context-empty">正在读取项目索引…</div>';
  const query = new URLSearchParams({ projectId: project.id, repositoryId: repository.id, task: $("#taskInput").value });
  try {
    const result = await api(`/api/context/candidates?${query}`);
    if (requestId !== state.contextRequestId) return;
    state.contextLimits = result.limits || state.contextLimits;
    state.candidates = (result.files || []).map(file => ({
      ...file,
      selectedByDefault: previousSelection.has(file.path) ? previousSelection.get(file.path) : file.selectedByDefault
    }));
    drawContextCandidates();
  } catch (error) {
    if (requestId !== state.contextRequestId) return;
    state.candidates = [];
    state.contextLimits = { maxFiles: 12, maxFileCharacters: 18_000, maxTotalCharacters: 48_000 };
    list.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "context-empty";
    empty.textContent = error.message;
    list.append(empty);
    updateContextSummary();
  }
  updateLaunchButton();
}

function drawContextCandidates() {
  const list = $("#contextList");
  list.replaceChildren();
  if (!state.candidates.length) {
    const empty = document.createElement("div");
    empty.className = "context-empty";
    empty.textContent = "00-INDEX.md 没有可用的 Markdown 链接。";
    list.append(empty);
    updateContextSummary();
    return;
  }
  for (const file of state.candidates) {
    const label = document.createElement("label");
    label.className = "context-row";
    const checkbox = document.createElement("input");
    checkbox.className = "context-checkbox";
    checkbox.type = "checkbox";
    checkbox.value = file.path;
    checkbox.checked = Boolean(file.selectedByDefault);
    checkbox.disabled = file.characters > state.contextLimits.maxFileCharacters;
    if (checkbox.disabled) checkbox.title = "此文件超过单文件上下文限制";
    checkbox.addEventListener("change", () => {
      const selected = selectedContextFiles();
      const size = state.candidates.filter(item => selected.includes(item.path)).reduce((sum, item) => sum + Number(item.characters || 0), 0);
      if (selected.length > state.contextLimits.maxFiles || size > state.contextLimits.maxTotalCharacters) {
        checkbox.checked = false;
        showToast(`上下文上限为 ${state.contextLimits.maxFiles} 份资料、${state.contextLimits.maxTotalCharacters.toLocaleString()} 字。`, true);
      }
      updateContextSummary();
      updateLaunchButton();
    });
    const glyph = document.createElement("span");
    glyph.className = "doc-glyph";
    glyph.textContent = "▤";
    const details = document.createElement("span");
    details.className = "doc-details";
    const docPath = document.createElement("span");
    docPath.className = "doc-path";
    docPath.textContent = file.path;
    const excerpt = document.createElement("span");
    excerpt.className = "doc-excerpt";
    excerpt.textContent = file.excerpt;
    details.append(docPath, excerpt);
    const size = document.createElement("span");
    size.className = "doc-size";
    size.textContent = `${Number(file.characters || 0).toLocaleString()} 字`;
    label.append(checkbox, glyph, details, size);
    list.append(label);
  }
  updateContextSummary();
}

function selectedContextFiles() {
  return [...document.querySelectorAll(".context-checkbox:checked")].map(input => input.value);
}

function updateContextSummary() {
  const selected = selectedContextFiles();
  const chars = state.candidates.filter(file => selected.includes(file.path)).reduce((sum, file) => sum + Number(file.characters || 0), 0);
  $("#contextCount").textContent = `${selected.length} 份资料已选`;
  $("#contextSize").textContent = `${chars.toLocaleString()} / ${state.contextLimits.maxTotalCharacters.toLocaleString()} 字`;
}

function updateLaunchButton() {
  const task = $("#taskInput").value.trim();
  const files = selectedContextFiles();
  const size = state.candidates.filter(file => files.includes(file.path)).reduce((sum, file) => sum + Number(file.characters || 0), 0);
  const oversized = state.candidates.some(file => files.includes(file.path) && file.characters > state.contextLimits.maxFileCharacters);
  $("#startSessionButton").disabled = !currentProject() || !currentRepository() || !task || task.length > 20_000 || !files.includes("00-INDEX.md") || files.length > state.contextLimits.maxFiles || size > state.contextLimits.maxTotalCharacters || oversized;
}

function setSessionStatus(label, kind = "idle") {
  const status = $("#sessionStatus");
  status.className = `status-pill status-${kind}`;
  status.innerHTML = `<i></i>${label}`;
}

function setSessionControls(active, running = false) {
  $("#followupInput").disabled = !active;
  $("#sendButton").disabled = !active;
  $("#closeSessionButton").disabled = !active;
  $("#interruptButton").classList.toggle("hidden", !active || !running);
  $("#composerHint").textContent = active ? "Enter 发送 · Shift + Enter 换行" : "开始会话后可以继续对话";
}

function ensureConversation() {
  $("#sessionIntro").classList.add("hidden");
  $("#conversationLog").classList.remove("hidden");
}

function appendMessage(role, text = "") {
  ensureConversation();
  const message = document.createElement("div");
  message.className = `chat-message ${role}`;
  const label = document.createElement("span");
  label.className = "message-label";
  label.textContent = role === "user" ? "你" : role === "assistant" ? "CODEX" : "WORKSPACE BRAIN";
  const content = document.createElement("div");
  content.className = "message-text";
  content.textContent = text;
  message.append(label, content);
  $("#conversationLog").append(message);
  $("#conversationLog").scrollTop = $("#conversationLog").scrollHeight;
  return content;
}

function appendDelta(text) {
  if (!text) return;
  if (!state.assistantNode) state.assistantNode = appendMessage("assistant");
  state.assistantNode.textContent += text;
  const log = $("#conversationLog");
  log.scrollTop = log.scrollHeight;
}

function appendSystem(text) {
  ensureConversation();
  const item = document.createElement("div");
  item.className = "session-event";
  item.textContent = text;
  $("#conversationLog").append(item);
  $("#conversationLog").scrollTop = $("#conversationLog").scrollHeight;
}

function appendActivity(data) {
  ensureConversation();
  const details = document.createElement("details");
  details.className = "activity-event";
  const summary = document.createElement("summary");
  const label = data.type === "commandExecution" ? "命令执行" : data.type === "fileChange" ? "文件变更" : (data.title || data.type || "工具活动");
  summary.textContent = `${label}${data.status ? ` · ${data.status}` : ""}`;
  details.append(summary);
  const description = [data.command, data.filePath, typeof data.exitCode === "number" ? `exit ${data.exitCode}` : ""].filter(Boolean).join("\n");
  if (description) {
    const pre = document.createElement("pre");
    pre.textContent = description;
    details.append(pre);
  }
  $("#conversationLog").append(details);
  $("#conversationLog").scrollTop = $("#conversationLog").scrollHeight;
}

function approvalCard(data) {
  const card = document.createElement("div");
  card.className = "approval-card";
  card.dataset.requestKey = data.requestKey;
  const head = document.createElement("div");
  head.className = "approval-head";
  const mark = document.createElement("span");
  mark.className = "approval-mark";
  mark.textContent = "!";
  const text = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = data.title;
  const subtitle = document.createElement("small");
  subtitle.textContent = data.reason || "Codex 正在等待你做一次性决定。";
  text.append(title, subtitle);
  head.append(mark, text);
  card.append(head);
  const detail = [
    data.command ? `命令：${data.command}` : "",
    data.cwd ? `工作目录：${data.cwd}` : "",
    data.grantRoot ? `本次请求的写入根目录：${data.grantRoot}` : "",
    data.itemId ? `操作：${data.itemId}` : "",
    data.changeSummary || ""
  ].filter(Boolean).join("\n");
  if (detail) {
    const pre = document.createElement("pre");
    pre.className = "approval-details";
    pre.textContent = detail;
    card.append(pre);
  }
  const actions = document.createElement("div");
  actions.className = "approval-actions";
  const choices = data.availableDecisions;
  const actionsToShow = [];
  if (!Array.isArray(choices) || choices.includes("decline") || data.method === "applyPatchApproval") actionsToShow.push(["decline", "拒绝", "approval-deny"]);
  if (!Array.isArray(choices) || choices.includes("accept") || data.method === "applyPatchApproval") actionsToShow.push(["accept", data.grantRoot ? "批准请求" : "批准一次", "approval-accept"]);
  for (const [decision, label, className] of actionsToShow) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api(`/api/sessions/${state.currentSessionId}/approval`, { method: "POST", body: JSON.stringify({ requestKey: data.requestKey, decision }) });
        card.remove();
      } catch (error) {
        button.disabled = false;
        showToast(error.message, true);
      }
    });
    actions.append(button);
  }
  card.append(actions);
  $("#approvalStack").append(card);
}

function textFromHistoryItem(item) {
  if (!item || typeof item !== "object") return "";
  if (typeof item.text === "string") return item.text;
  if (typeof item.message === "string") return item.message;
  if (Array.isArray(item.content)) return item.content.map(part => typeof part?.text === "string" ? part.text : "").filter(Boolean).join("\n");
  return "";
}

function renderHistory(turns) {
  if (!Array.isArray(turns)) return;
  for (const turn of turns) {
    for (const item of turn.items || []) {
      if (item.type === "userMessage") {
        const text = textFromHistoryItem(item);
        if (text) appendMessage("user", text);
      } else if (item.type === "agentMessage") {
        const text = textFromHistoryItem(item);
        if (text) appendMessage("assistant", text);
      }
    }
  }
}

function handleSessionEvent(event) {
  if (!event || event.id <= state.lastEventId) return;
  state.lastEventId = event.id;
  const data = event.data || {};
  switch (event.type) {
    case "session-started":
      setSessionStatus("已连接", "running");
      setSessionControls(true, true);
      appendSystem(`已在 ${data.repository} · ${data.platform} 开启会话，装载 ${data.contextSources?.length || 0} 份项目资料。`);
      break;
    case "session-resumed":
      setSessionStatus("已恢复", "running");
      setSessionControls(true, false);
      appendSystem(data.message || "Codex 会话已恢复。");
      break;
    case "history":
      renderHistory(data.turns);
      break;
    case "assistant-delta":
      appendDelta(data.text);
      setSessionStatus("正在处理", "running");
      setSessionControls(true, true);
      break;
    case "turn-started":
      setSessionStatus("正在处理", "running");
      setSessionControls(true, true);
      break;
    case "turn-submitted":
      state.assistantNode = null;
      setSessionStatus("正在处理", "running");
      setSessionControls(true, true);
      break;
    case "turn-completed":
      state.assistantNode = null;
      setSessionStatus("等待输入", "idle");
      setSessionControls(true, false);
      if (data.status && data.status !== "completed") appendSystem(`回合结束：${data.status}`);
      break;
    case "activity":
    case "activity-completed":
      appendActivity(data);
      break;
    case "approval-request":
      setSessionStatus("等待审批", "waiting");
      approvalCard(data);
      break;
    case "approval-resolved":
      document.querySelector(`[data-request-key="${CSS.escape(data.requestKey)}"]`)?.remove();
      appendSystem(data.decision === "accept" ? "已批准本次操作。" : "已拒绝本次操作。");
      break;
    case "runtime-error":
      state.assistantNode = null;
      setSessionStatus("运行时错误", "error");
      appendMessage("assistant", data.message || "Codex Runtime returned an error.");
      break;
    case "runtime-notice":
      appendSystem(data.message || "Codex sent a runtime notice.");
      break;
    case "runtime-closed":
      setSessionStatus("连接已关闭", "idle");
      setSessionControls(false);
      appendSystem("Codex App Server connection closed. You can reconnect from the session list.");
      break;
    default:
      break;
  }
}

function connectEventStream(sessionId) {
  state.eventSource?.close();
  state.eventSource = null;
  state.currentSessionId = sessionId;
  state.lastEventId = 0;
  state.assistantNode = null;
  $("#conversationLog").replaceChildren();
  $("#approvalStack").replaceChildren();
  ensureConversation();
  const stream = new EventSource(`/api/sessions/${sessionId}/events`);
  state.eventSource = stream;
  stream.onmessage = message => {
    try { handleSessionEvent(JSON.parse(message.data)); } catch { /* Ignore a malformed event and keep the stream alive. */ }
  };
  stream.onerror = () => {
    if (stream.readyState === EventSource.CLOSED) setSessionStatus("重连中", "waiting");
  };
  setSessionControls(true, false);
}

async function startSession() {
  const button = $("#startSessionButton");
  button.disabled = true;
  const task = $("#taskInput").value.trim();
  try {
    setSessionStatus("正在连接 Codex", "waiting");
    $("#sessionIntro").classList.add("hidden");
    $("#conversationLog").classList.remove("hidden");
    $("#conversationLog").replaceChildren();
    $("#approvalStack").replaceChildren();
    const result = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ projectId: state.projectId, repositoryId: state.repositoryId, task, contextFiles: selectedContextFiles() })
    });
    connectEventStream(result.session.id);
    appendMessage("user", task);
    await loadRegistry();
    showToast("Codex 会话已启动。");
  } catch (error) {
    setSessionStatus("启动失败", "error");
    showToast(error.message, true);
  } finally {
    updateLaunchButton();
  }
}

async function restoreSession(sessionId) {
  const session = state.sessions.find(item => item.id === sessionId);
  if (!session) return;
  const project = state.projects.find(item => item.id === session.projectId);
  if (!project || !project.repositories.some(repo => repo.id === session.repositoryId)) {
    showToast("项目或仓库已不在本机登记中。", true);
    return;
  }
  state.eventSource?.close();
  state.eventSource = null;
  state.currentSessionId = "";
  await selectProject(session.projectId, session.repositoryId);
  $("#sessionsDialog").close();
  try {
    if (!session.active) {
      setSessionStatus("正在恢复", "waiting");
      await api(`/api/sessions/${session.id}/resume`, { method: "POST", body: "{}" });
      await loadRegistry();
    }
    connectEventStream(session.id);
    showToast("工作会话已恢复。");
  } catch (error) {
    setSessionStatus("恢复失败", "error");
    showToast(error.message, true);
  }
}

function renderSessionList() {
  const list = $("#sessionList");
  list.replaceChildren();
  const sessions = state.sessions.slice(0, 8);
  $("#sessionCount").textContent = String(state.sessions.length);
  if (!sessions.length) {
    const empty = document.createElement("div");
    empty.className = "session-item";
    empty.textContent = "还没有会话";
    list.append(empty);
    renderSessionsDialog();
    return;
  }
  for (const session of sessions) {
    const project = state.projects.find(item => item.id === session.projectId);
    const repo = project?.repositories.find(item => item.id === session.repositoryId);
    const button = document.createElement("button");
    button.type = "button";
    button.className = `session-item${session.id === state.currentSessionId ? " active" : ""}`;
    const title = document.createElement("strong");
    title.textContent = `${project?.name || session.projectId} · ${repo?.name || session.repositoryId}`;
    const detail = document.createElement("small");
    detail.textContent = `${session.active ? "会话运行中" : "可恢复"} · ${new Date(session.lastUsedAt || session.createdAt).toLocaleString()}`;
    button.append(title, detail);
    button.addEventListener("click", () => restoreSession(session.id));
    list.append(button);
  }
  renderSessionsDialog();
}

function renderSessionsDialog() {
  const list = $("#sessionsDialogList");
  list.replaceChildren();
  if (!state.sessions.length) {
    const empty = document.createElement("div");
    empty.className = "context-empty";
    empty.textContent = "还没有保存的本机会话。";
    list.append(empty);
    return;
  }
  for (const session of state.sessions) {
    const project = state.projects.find(item => item.id === session.projectId);
    const repo = project?.repositories.find(item => item.id === session.repositoryId);
    const row = document.createElement("div");
    row.className = "session-modal-row";
    const info = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `${project?.name || session.projectId} · ${repo?.name || session.repositoryId}`;
    const meta = document.createElement("small");
    meta.textContent = `${session.active ? "运行中" : "可恢复"} · ${session.contextCount} 份上下文 · ${new Date(session.lastUsedAt || session.createdAt).toLocaleString()}`;
    info.append(title, meta);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = session.active ? "打开" : "恢复";
    button.addEventListener("click", () => restoreSession(session.id));
    row.append(info, button);
    list.append(row);
  }
}

function addRepositoryRow(repository = {}) {
  const row = document.createElement("div");
  row.className = "repo-row";
  const name = document.createElement("input");
  name.className = "repo-name-input";
  name.placeholder = "仓库名称";
  name.maxLength = 100;
  name.required = true;
  name.value = repository.name || "";
  name.setAttribute("aria-label", "仓库名称");
  const id = document.createElement("input");
  id.className = "repo-id-input";
  id.placeholder = "仓库 ID";
  id.pattern = "[a-z0-9][a-z0-9._-]*";
  id.maxLength = 64;
  id.required = true;
  id.value = repository.id || "";
  id.setAttribute("aria-label", "稳定仓库 ID");
  const platform = document.createElement("select");
  platform.className = "repo-platform-select";
  platform.setAttribute("aria-label", "平台");
  for (const [value, label] of [["android","Android"],["ios","iOS"],["harmonyos","HarmonyOS"],["web","Web"],["backend","Backend"],["desktop","Desktop"],["other","Other"]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    option.selected = value === (repository.platform || "other");
    platform.append(option);
  }
  const root = document.createElement("input");
  root.className = "repo-root-input";
  root.placeholder = "本机仓库绝对路径";
  root.required = true;
  root.value = repository.root || "";
  root.setAttribute("aria-label", "本机仓库绝对路径");
  const remove = document.createElement("button");
  remove.className = "repo-remove";
  remove.type = "button";
  remove.textContent = "×";
  remove.title = "移除此行";
  remove.addEventListener("click", () => {
    if ($("#repositoryRows").children.length > 1) row.remove();
    else showToast("项目至少要关联一个代码仓库。", true);
  });
  row.append(name, platform, id, root, remove);
  $("#repositoryRows").append(row);
}

function openProjectDialog(project = null) {
  state.editingProjectId = project?.id || "";
  $("#projectDialogTitle").textContent = project ? "编辑项目登记" : "登记项目";
  $("#saveProjectButton").textContent = project ? "保存修改 →" : "保存登记 →";
  $("#projectIdInput").value = project?.id || "";
  $("#projectIdInput").disabled = Boolean(project);
  $("#projectNameInput").value = project?.name || "";
  $("#knowledgeRootInput").value = project?.knowledgeRoot || "";
  $("#repositoryRows").replaceChildren();
  for (const repository of project?.repositories || []) addRepositoryRow(repository);
  if (!project) addRepositoryRow();
  $("#projectDialog").showModal();
}

async function saveProject(event) {
  event.preventDefault();
  const button = $("#saveProjectButton");
  button.disabled = true;
  const repositories = [...document.querySelectorAll(".repo-row")].map(row => ({
    name: row.querySelector(".repo-name-input").value.trim(),
    platform: row.querySelector(".repo-platform-select").value,
    id: row.querySelector(".repo-id-input").value.trim(),
    root: row.querySelector(".repo-root-input").value.trim()
  }));
  const project = {
    id: $("#projectIdInput").value.trim(),
    name: $("#projectNameInput").value.trim(),
    knowledgeRoot: $("#knowledgeRootInput").value.trim(),
    repositories
  };
  try {
    await api("/api/projects", { method: "POST", body: JSON.stringify(project) });
    $("#projectDialog").close();
    await loadRegistry();
    await selectProject(project.id, repositories[0]?.id);
    showToast("项目登记已保存在本机。原始目录未被改动。");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
  }
}

async function removeProject() {
  const project = currentProject();
  if (!project) return;
  const confirmed = window.confirm(`移除“${project.name}”的本机登记？这不会删除或移动任何项目目录。`);
  if (!confirmed) return;
  try {
    await api(`/api/projects/${encodeURIComponent(project.id)}`, { method: "DELETE" });
    state.projectId = "";
    state.repositoryId = "";
    await loadRegistry();
    showToast("项目登记已移除，项目目录保留原位。");
  } catch (error) { showToast(error.message, true); }
}

async function sendFollowup() {
  const text = $("#followupInput").value.trim();
  if (!text || !state.currentSessionId) return;
  $("#followupInput").value = "";
  appendMessage("user", text);
  state.assistantNode = null;
  try {
    await api(`/api/sessions/${state.currentSessionId}/turn`, { method: "POST", body: JSON.stringify({ text }) });
    setSessionStatus("正在处理", "running");
    setSessionControls(true, true);
  } catch (error) {
    appendMessage("assistant", error.message);
    showToast(error.message, true);
  }
}

async function interruptTurn() {
  if (!state.currentSessionId) return;
  try {
    await api(`/api/sessions/${state.currentSessionId}/interrupt`, { method: "POST", body: "{}" });
    showToast("已发送中断请求。");
  } catch (error) { showToast(error.message, true); }
}

async function closeSession() {
  if (!state.currentSessionId) return;
  try {
    await api(`/api/sessions/${state.currentSessionId}/close`, { method: "POST", body: "{}" });
    state.eventSource?.close();
    state.eventSource = null;
    state.currentSessionId = "";
    state.assistantNode = null;
    setSessionStatus("连接已结束", "idle");
    setSessionControls(false);
    await loadRegistry();
    showToast("会话连接已结束；Codex 中的会话仍可从本机恢复。");
  } catch (error) { showToast(error.message, true); }
}

$("#addProjectButton").addEventListener("click", () => openProjectDialog());
$("#registerProjectButton").addEventListener("click", () => openProjectDialog());
$("#welcomeRegisterButton").addEventListener("click", () => openProjectDialog());
$("#closeProjectDialog").addEventListener("click", () => $("#projectDialog").close());
$("#cancelProjectDialog").addEventListener("click", () => $("#projectDialog").close());
$("#addRepositoryButton").addEventListener("click", () => addRepositoryRow());
$("#projectForm").addEventListener("submit", saveProject);
$("#projectSelect").addEventListener("change", event => selectProject(event.target.value));
$("#repositorySelect").addEventListener("change", async event => {
  state.candidates = [];
  $("#contextList").replaceChildren();
  state.repositoryId = event.target.value;
  updateWorkspaceHeader();
  await loadContextCandidates();
});
$("#taskInput").addEventListener("input", () => {
  updateLaunchButton();
  clearTimeout(state.contextTimer);
  state.contextTimer = setTimeout(loadContextCandidates, 450);
});
$("#startSessionButton").addEventListener("click", startSession);
$("#editProjectButton").addEventListener("click", () => openProjectDialog(currentProject()));
$("#removeProjectButton").addEventListener("click", removeProject);
$("#sendButton").addEventListener("click", sendFollowup);
$("#followupInput").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendFollowup(); }
});
$("#interruptButton").addEventListener("click", interruptTurn);
$("#closeSessionButton").addEventListener("click", closeSession);
$("#recentSessionsButton").addEventListener("click", () => { renderSessionsDialog(); $("#sessionsDialog").showModal(); });
$("#closeSessionsDialog").addEventListener("click", () => $("#sessionsDialog").close());

loadRegistry();
