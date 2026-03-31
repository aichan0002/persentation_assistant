import path from "node:path";
import { promises as fs } from "node:fs";
import type { AppProjectSummary, ProjectWorkspaceState } from "../../src/shared/models";
import { computeTotalDuration } from "../../src/shared/models";

const REGISTRY_FILE = "projects.json";
const PROJECT_FILE = "project.json";

export type ProjectRegistry = {
  projects: AppProjectSummary[];
};

export const toPosix = (value: string) => value.replace(/\\/g, "/");

export const ensureDir = async (dirPath: string) => {
  await fs.mkdir(dirPath, { recursive: true });
};

export const readJson = async <T>(filePath: string, fallback: T): Promise<T> => {
  try {
    const content = await fs.readFile(filePath, "utf-8");
    return JSON.parse(content) as T;
  } catch {
    return fallback;
  }
};

export const writeJson = async (filePath: string, data: unknown) => {
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf-8");
};

export const createProjectStore = (workspaceRoot: string) => {
  const getProjectsRoot = () => path.join(workspaceRoot, "projects");
  const getRegistryPath = () => path.join(workspaceRoot, REGISTRY_FILE);
  const getProjectDir = (projectId: string) => path.join(getProjectsRoot(), projectId);
  const getProjectFilePath = (projectId: string) => path.join(getProjectDir(projectId), PROJECT_FILE);

  const createProjectFolders = async (projectId: string) => {
    const projectDir = getProjectDir(projectId);
    await Promise.all([
      ensureDir(projectDir),
      ensureDir(path.join(projectDir, "source")),
      ensureDir(path.join(projectDir, "slides")),
      ensureDir(path.join(projectDir, "slides", "images")),
      ensureDir(path.join(projectDir, "slides", "text")),
      ensureDir(path.join(projectDir, "audio")),
      ensureDir(path.join(projectDir, "audio", "narration")),
      ensureDir(path.join(projectDir, "audio", "subtitles")),
      ensureDir(path.join(projectDir, "exports")),
      ensureDir(path.join(projectDir, "exports", "audio")),
      ensureDir(path.join(projectDir, "exports", "scripts")),
      ensureDir(path.join(projectDir, "exports", "video")),
      ensureDir(path.join(projectDir, "exports", "packages")),
      ensureDir(path.join(projectDir, "notes")),
      ensureDir(path.join(projectDir, "analysis"))
    ]);
  };

  const getRegistry = async (): Promise<ProjectRegistry> => {
    await ensureDir(workspaceRoot);
    return readJson<ProjectRegistry>(getRegistryPath(), { projects: [] });
  };

  const saveRegistry = async (registry: ProjectRegistry) => {
    await ensureDir(workspaceRoot);
    await writeJson(getRegistryPath(), registry);
  };

  const loadWorkspace = async (projectId: string) => {
    const state = await readJson<ProjectWorkspaceState | null>(getProjectFilePath(projectId), null);
    if (!state) {
      throw new Error(`Project ${projectId} not found.`);
    }
    return state;
  };

  const saveWorkspace = async (workspace: ProjectWorkspaceState) => {
    workspace.project.updatedAt = new Date().toISOString();
    workspace.project.totalDurationSeconds = computeTotalDuration(workspace.slides);
    await writeJson(getProjectFilePath(workspace.project.id), workspace);
  };

  const refreshRegistrySummary = (workspace: ProjectWorkspaceState): AppProjectSummary => ({
    id: workspace.project.id,
    name: workspace.project.name,
    updatedAt: workspace.project.updatedAt,
    slideCount: workspace.slides.length,
    totalDurationSeconds: workspace.project.totalDurationSeconds,
    sourceType: workspace.project.sourceType,
    projectPath: toPosix(getProjectDir(workspace.project.id))
  });

  const updateRegistryForWorkspace = async (workspace: ProjectWorkspaceState) => {
    const registry = await getRegistry();
    const summary = refreshRegistrySummary(workspace);
    const index = registry.projects.findIndex((project) => project.id === summary.id);
    if (index >= 0) {
      registry.projects[index] = summary;
    } else {
      registry.projects.unshift(summary);
    }
    await saveRegistry(registry);
    return summary;
  };

  const clearProjectDerivedAssets = async (projectId: string) => {
    const projectDir = getProjectDir(projectId);
    await Promise.all([
      fs.rm(path.join(projectDir, "slides"), { recursive: true, force: true }),
      fs.rm(path.join(projectDir, "analysis"), { recursive: true, force: true }),
      fs.rm(path.join(projectDir, "audio"), { recursive: true, force: true }),
      fs.rm(path.join(projectDir, "exports"), { recursive: true, force: true })
    ]);
    await ensureDir(path.join(projectDir, "slides", "images"));
    await ensureDir(path.join(projectDir, "slides", "text"));
    await ensureDir(path.join(projectDir, "analysis"));
    await ensureDir(path.join(projectDir, "audio", "narration"));
    await ensureDir(path.join(projectDir, "audio", "subtitles"));
    await ensureDir(path.join(projectDir, "exports", "audio"));
    await ensureDir(path.join(projectDir, "exports", "scripts"));
    await ensureDir(path.join(projectDir, "exports", "video"));
    await ensureDir(path.join(projectDir, "exports", "packages"));
  };

  return {
    workspaceRoot,
    getProjectsRoot,
    getProjectDir,
    getProjectFilePath,
    createProjectFolders,
    getRegistry,
    saveRegistry,
    loadWorkspace,
    saveWorkspace,
    updateRegistryForWorkspace,
    clearProjectDerivedAssets
  };
};
