import { contextBridge, ipcRenderer } from "electron";
import type { AppProjectSummary, ProjectWorkspaceState, TaskProgress } from "../src/shared/models";

const api = {
  listProjects: () => ipcRenderer.invoke("projects:list") as Promise<AppProjectSummary[]>,
  createProject: (name: string) => ipcRenderer.invoke("projects:create", name) as Promise<AppProjectSummary>,
  deleteProject: (projectId: string) => ipcRenderer.invoke("projects:delete", projectId) as Promise<boolean>,
  openProject: (projectId: string) => ipcRenderer.invoke("projects:open", projectId) as Promise<ProjectWorkspaceState>,
  saveWorkspace: (workspace: ProjectWorkspaceState) =>
    ipcRenderer.invoke("projects:save-workspace", workspace) as Promise<AppProjectSummary>,
  importSource: (projectId: string) =>
    ipcRenderer.invoke("projects:import-source", projectId) as Promise<ProjectWorkspaceState | null>,
  importExplanation: (projectId: string) =>
    ipcRenderer.invoke("projects:import-explanation", projectId) as Promise<ProjectWorkspaceState | null>,
  reanalyzeSlide: (projectId: string, slideId: string) =>
    ipcRenderer.invoke("projects:reanalyze-slide", projectId, slideId) as Promise<ProjectWorkspaceState>,
  generateNarrationForSlide: (projectId: string, slideId: string) =>
    ipcRenderer.invoke("projects:generate-narration-slide", projectId, slideId) as Promise<ProjectWorkspaceState>,
  generateNarrationForAllSlides: (projectId: string) =>
    ipcRenderer.invoke("projects:generate-narration-all", projectId) as Promise<ProjectWorkspaceState>,
  exportAudioFiles: (projectId: string) =>
    ipcRenderer.invoke("projects:export-audio-files", projectId) as Promise<{
      workspace: ProjectWorkspaceState;
      outputPath: string;
    }>,
  exportScripts: (projectId: string) =>
    ipcRenderer.invoke("projects:export-scripts", projectId) as Promise<{
      workspace: ProjectWorkspaceState;
      outputPath: string;
    }>,
  exportProjectPackage: (projectId: string) =>
    ipcRenderer.invoke("projects:export-project-package", projectId) as Promise<{
      workspace: ProjectWorkspaceState;
      outputPath: string;
    }>,
  exportFinalVideo: (projectId: string) =>
    ipcRenderer.invoke("projects:export-final-video", projectId) as Promise<{
      workspace: ProjectWorkspaceState;
      outputPath: string;
    }>,
  getTaskProgress: (projectId: string) =>
    ipcRenderer.invoke("projects:get-task-progress", projectId) as Promise<TaskProgress>,
  generateDebugBundle: (projectId: string) =>
    ipcRenderer.invoke("projects:generate-debug-bundle", projectId) as Promise<{ reportPath: string; debugDir: string }>,
  readImageDataUrl: (imagePath: string) =>
    ipcRenderer.invoke("app:read-image-data-url", imagePath) as Promise<string | null>,
  getAppPaths: () =>
    ipcRenderer.invoke("app:get-paths") as Promise<{ appDataRoot: string; projectsRoot: string }>
};

contextBridge.exposeInMainWorld("presentationCoachApi", api);
