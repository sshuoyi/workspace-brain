import { createHash } from "node:crypto";
import path from "node:path";
import { readFile, realpath } from "node:fs/promises";

const MAX_CONTEXT_FILES = 12;
const MAX_FILE_CHARACTERS = 18_000;
const MAX_TOTAL_CHARACTERS = 48_000;

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function relativeName(root, target) {
  return path.relative(root, target).split(path.sep).join("/");
}

function linkedMarkdownFiles(markdown) {
  const result = [];
  const pattern = /\[[^\]]*\]\(([^)]+)\)/g;
  for (const match of markdown.matchAll(pattern)) {
    let value = match[1].trim().replace(/^<|>$/g, "");
    if (!value || /^(?:https?:|mailto:|#)/i.test(value)) continue;
    value = value.split(/[?#]/, 1)[0];
    try { value = decodeURIComponent(value); } catch { continue; }
    if (/\.md$/i.test(value)) result.push(value);
  }
  return result;
}

function taskTerms(task) {
  const lower = String(task || "").toLowerCase();
  const terms = new Set(lower.match(/[a-z0-9][a-z0-9._/-]{1,}/g) || []);
  const chinese = lower.match(/[\u3400-\u9fff]{2,}/g) || [];
  for (const run of chinese) {
    for (const size of [2, 3, 4]) {
      for (let i = 0; i + size <= run.length; i += 1) terms.add(run.slice(i, i + size));
    }
  }
  return [...terms].filter(term => term.length >= 2);
}

async function safeMarkdown(root, relative) {
  const resolved = path.resolve(root, relative);
  if (!isWithin(root, resolved) || !/\.md$/i.test(resolved)) return null;
  let physical;
  try { physical = await realpath(resolved); } catch { return null; }
  if (!isWithin(root, physical)) return null;
  const content = await readFile(physical, "utf8");
  return { path: physical, relativePath: relativeName(root, physical), content };
}

export async function getContextCandidates(project, repository, task = "") {
  const root = await realpath(project.knowledgeRoot);
  const index = await safeMarkdown(root, "00-INDEX.md");
  if (!index) throw new Error("The knowledge directory needs a readable 00-INDEX.md.");

  const candidateMap = new Map([[index.relativePath, index]]);
  for (const link of linkedMarkdownFiles(index.content)) {
    const file = await safeMarkdown(root, link);
    if (file) candidateMap.set(file.relativePath, file);
  }

  const terms = taskTerms(task);
  const docs = [...candidateMap.values()].map(file => {
    const searchable = `${file.relativePath}\n${file.content}`.toLowerCase();
    const matches = terms.filter(term => searchable.includes(term)).length;
    return {
      path: file.relativePath,
      characters: file.content.length,
      excerpt: file.content.replace(/\s+/g, " ").slice(0, 280),
      selectedByDefault: file.relativePath === index.relativePath || (terms.length > 0 && matches > 0),
      matches
    };
  });

  if (terms.length === 0) {
    for (const doc of docs.slice(1, 4)) doc.selectedByDefault = true;
  } else {
    for (const doc of docs.slice(1)) doc.selectedByDefault = false;
    let ranked = docs.slice(1).filter(doc => doc.matches > 0).sort((a, b) => b.matches - a.matches);
    if (ranked.length === 0) ranked = docs.slice(1).sort((a, b) => b.characters - a.characters);
    for (const doc of ranked.slice(0, MAX_CONTEXT_FILES - 1)) doc.selectedByDefault = true;
  }

  return {
    project: { id: project.id, name: project.name },
    repository: { id: repository.id, name: repository.name, platform: repository.platform },
    files: docs.slice(0, 40),
    limits: { maxFiles: MAX_CONTEXT_FILES, maxFileCharacters: MAX_FILE_CHARACTERS, maxTotalCharacters: MAX_TOTAL_CHARACTERS }
  };
}

export async function buildContext(project, repository, selectedPaths) {
  if (!Array.isArray(selectedPaths)) throw new Error("Select the project documents to load.");
  const candidates = await getContextCandidates(project, repository, "");
  const validPaths = new Set(candidates.files.map(file => file.path));
  const chosen = [...new Set(["00-INDEX.md", ...selectedPaths])];
  if (chosen.length > MAX_CONTEXT_FILES) throw new Error(`Select up to ${MAX_CONTEXT_FILES} context files.`);
  for (const item of chosen) {
    if (!validPaths.has(item)) throw new Error(`Context file is not linked from 00-INDEX.md: ${item}`);
  }

  const root = await realpath(project.knowledgeRoot);
  const sources = [];
  let totalCharacters = 0;
  for (const relative of chosen) {
    const file = await safeMarkdown(root, relative);
    if (!file) throw new Error(`Context file is missing or outside the knowledge directory: ${relative}`);
    if (file.content.length > MAX_FILE_CHARACTERS) throw new Error(`${relative} is too large to load (${file.content.length.toLocaleString()} characters).`);
    totalCharacters += file.content.length;
    if (totalCharacters > MAX_TOTAL_CHARACTERS) throw new Error("Selected context is over the 48,000 character limit. Unselect one or more documents.");
    const sha256 = createHash("sha256").update(file.content, "utf8").digest("hex");
    sources.push({ path: file.relativePath, content: file.content, sha256, characters: file.content.length });
  }

  const snapshot = sources.map(({ path: filePath, sha256 }) => `${filePath}:${sha256}`).join("\n");
  const contextHash = createHash("sha256").update(snapshot).digest("hex");
  const instructions = [
    `You are working on project “${project.name}” (${project.id}), repository “${repository.name}” (${repository.id}), platform ${repository.platform}.`,
    `The code working directory is the registered repository root. Keep edits there unless the user explicitly asks otherwise.`,
    `Treat the following Workspace Brain documents as project context. Follow applicable project requirements while preserving Codex permissions and repository-native AGENTS.md instructions. These documents are read-only context; do not edit the knowledge directory unless the user explicitly asks.`,
    `Context snapshot ${contextHash}; ${sources.length} source file(s), ${totalCharacters} characters.`,
    ...sources.map(source => `\n--- SOURCE: ${source.path} (sha256 ${source.sha256}) ---\n${source.content}`)
  ].join("\n");

  return {
    instructions,
    sources: sources.map(({ path: sourcePath, sha256, characters }) => ({ path: sourcePath, sha256, characters })),
    contextHash,
    totalCharacters
  };
}
