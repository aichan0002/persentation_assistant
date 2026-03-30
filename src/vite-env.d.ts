/// <reference types="vite/client" />

import type { AppProjectSummary, ProjectWorkspaceState, TaskProgress } from "./shared/models";

declare global {
  interface Window {
    presentationCoachApi: {
      listProjects: () => Promise<AppProjectSummary[]>;
      createProject: (name: string) => Promise<AppProjectSummary>;
      deleteProject: (projectId: string) => Promise<boolean>;
      openProject: (projectId: string) => Promise<ProjectWorkspaceState>;
      saveWorkspace: (workspace: ProjectWorkspaceState) => Promise<AppProjectSummary>;
      importSource: (projectId: string) => Promise<ProjectWorkspaceState | null>;
      importExplanation: (projectId: string) => Promise<ProjectWorkspaceState | null>;
      reanalyzeSlide: (projectId: string, slideId: string) => Promise<ProjectWorkspaceState>;
      getTaskProgress: (projectId: string) => Promise<TaskProgress>;
      generateDebugBundle: (projectId: string) => Promise<{ reportPath: string; debugDir: string }>;
      readImageDataUrl: (imagePath: string) => Promise<string | null>;
      getAppPaths: () => Promise<{ appDataRoot: string; projectsRoot: string; }>;
    };
  }
}

export {};
