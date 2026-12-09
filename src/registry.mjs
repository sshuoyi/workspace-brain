import os from "node:os";
import path from "node:path";
import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";

const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const REPOSITORY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PLATFORMS = new Set(["android", "ios", "harmonyos", "web", "backend", "desktop", "other"]);

function stateDirectory() {
  if (process.env.WORKSPACE_BRAIN_HOME) return path.resolve(process.env.WORKSPACE_BRAIN_HOME);
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "WorkspaceBrain");
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "workspace-brain");
}

export async function loadRegistry() {
  const directory = stateDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filePath = path.join(directory, "registry.json");
  let data = { schemaVersion: 1, projects: [], sessions: [] };

  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8"));
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.projects) || !Array.isArray(parsed.sessions)) {
      throw new Error("Unsupported local registry format.");
    }
    data = parsed;
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error(`Cannot read the local project registry: ${error.message}`);
  }

  return {
    directory,
    filePath,
    data,
    async save() {
      const tempPath = `${filePath}.tmp`;
      await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(tempPath, filePath);
    }
  };
}

export async function canonicalDirectory(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
  let candidate = value.trim();
  if (candidate === "~") candidate = os.homedir();
  else if (candidate.startsWith(`~${path.sep}`)) candidate = path.join(os.homedir(), candidate.slice(2));
  if (!path.isAbsolute(candidate)) throw new Error(`${label} must be an absolute local path.`);

  let resolved;
  try {
    resolved = await realpath(candidate);
  } catch {
    throw new Error(`${label} does not exist or cannot be accessed.`);
  }
  const details = await stat(resolved);
  if (!details.isDirectory()) throw new Error(`${label} must point to a directory.`);
  return resolved;
}

export async function validateProjectInput(input) {
  if (!input || typeof input !== "object") throw new Error("Project details are required.");
  const id = String(input.id || "").trim().toLowerCase();
  const name = String(input.name || "").trim();
  if (!PROJECT_ID_PATTERN.test(id)) throw new Error("Project ID must use lowercase letters, numbers, dot, dash or underscore.");
  if (!name || name.length > 100) throw new Error("Project name is required and must be under 100 characters.");
  if (!Array.isArray(input.repositories) || input.repositories.length < 1 || input.repositories.length > 20) {
    throw new Error("Add between 1 and 20 code repositories.");
  }

  const knowledgeRoot = await canonicalDirectory(input.knowledgeRoot, "Knowledge directory");
  const seen = new Set();
  const repositories = [];
  for (const raw of input.repositories) {
    const repoId = String(raw?.id || "").trim().toLowerCase();
    const platform = String(raw?.platform || "other").trim().toLowerCase();
    const repoName = String(raw?.name || repoId).trim();
    if (!REPOSITORY_ID_PATTERN.test(repoId)) throw new Error("Repository IDs must use lowercase letters, numbers, dot, dash or underscore.");
    if (seen.has(repoId)) throw new Error(`Repository ID “${repoId}” is repeated.`);
    if (!PLATFORMS.has(platform)) throw new Error(`Unsupported platform label: ${platform}.`);
    if (!repoName || repoName.length > 100) throw new Error(`Repository “${repoId}” needs a short display name.`);
    seen.add(repoId);
    repositories.push({ id: repoId, name: repoName, platform, root: await canonicalDirectory(raw.root, `Repository ${repoName}`) });
  }

  return { id, name, knowledgeRoot, repositories, updatedAt: new Date().toISOString() };
}

export function findProject(registry, projectId) {
  return registry.data.projects.find(project => project.id === projectId);
}

export function findRepository(project, repositoryId) {
  return project?.repositories.find(repository => repository.id === repositoryId);
}
