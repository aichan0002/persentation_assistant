import { app, BrowserWindow, dialog, ipcMain } from "electron";
import path from "node:path";
import { promises as fs } from "node:fs";
import type { ProjectWorkspaceState, TaskProgress } from "../src/shared/models";
import {
  createInitialWorkspace,
  generateProjectDebugBundle,
  hydrateLegacyWorkspace,
  importProjectSource,
  reanalyzeSlide
} from "./services/import-service";
import { createProjectStore, ensureDir, toPosix } from "./services/project-store";

const APP_NAME = "Presentation Coach Assistant";

let mainWindow: BrowserWindow | null = null;
const taskProgressByProject = new Map<string, TaskProgress>();

const workspaceRoot = path.join(app.getPath("userData"), "workspace");
const projectStore = createProjectStore(workspaceRoot);

const setTaskProgress = (projectId: string, progress: TaskProgress) => {
  taskProgressByProject.set(projectId, progress);
};

const clearTaskProgress = (projectId: string) => {
  taskProgressByProject.delete(projectId);
};

const createWindow = async () => {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 1280,
    minHeight: 820,
    title: APP_NAME,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    await mainWindow.loadURL(devServerUrl);
  } else {
    await mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }
};

ipcMain.handle("projects:list", async () => {
  const registry = await projectStore.getRegistry();
  return registry.projects.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
});

ipcMain.handle("projects:create", async (_event, name: string) => {
  const workspace = await createInitialWorkspace(projectStore, name);
  return projectStore.updateRegistryForWorkspace(workspace);
});

ipcMain.handle("projects:delete", async (_event, projectId: string) => {
  const registry = await projectStore.getRegistry();
  registry.projects = registry.projects.filter((project) => project.id !== projectId);
  await projectStore.saveRegistry(registry);
  await fs.rm(projectStore.getProjectDir(projectId), { recursive: true, force: true });
  return true;
});

ipcMain.handle("projects:open", async (_event, projectId: string) => {
  const workspace = await projectStore.loadWorkspace(projectId);
  return hydrateLegacyWorkspace(workspace);
});

ipcMain.handle("projects:save-workspace", async (_event, workspace: ProjectWorkspaceState) => {
  const normalized = hydrateLegacyWorkspace(workspace);
  await projectStore.saveWorkspace(normalized);
  return projectStore.updateRegistryForWorkspace(normalized);
});

ipcMain.handle("projects:import-source", async (_event, projectId: string) => {
  const result = await dialog.showOpenDialog({
    title: "選擇 PPTX 或 PDF",
    properties: ["openFile"],
    filters: [{ name: "簡報檔案", extensions: ["pptx", "pdf"] }]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const sourcePath = result.filePaths[0];
  const sourceType = sourcePath.toLowerCase().endsWith(".pptx") ? "pptx" : "pdf";

  try {
    setTaskProgress(projectId, {
      active: true,
      stage: "開始匯入",
      percent: 0,
      detail: path.basename(sourcePath)
    });

    return await importProjectSource({
      store: projectStore,
      projectId,
      sourcePath,
      sourceType,
      reportProgress: ({ stage, percent, detail }) => {
        setTaskProgress(projectId, {
          active: true,
          stage,
          percent,
          detail: detail ?? null
        });
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`[import-source ${sourceType} ${sourcePath}] ${message}`);
  } finally {
    setTimeout(() => clearTaskProgress(projectId), 1500);
  }
});

ipcMain.handle("projects:import-explanation", async (_event, projectId: string) => {
  const result = await dialog.showOpenDialog({
    title: "選擇補充說明文字",
    properties: ["openFile"],
    filters: [{ name: "文字檔", extensions: ["txt", "md"] }]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const explanationPath = result.filePaths[0];
  const fileName = path.basename(explanationPath);
  const destination = path.join(projectStore.getProjectDir(projectId), "notes", fileName);
  await fs.copyFile(explanationPath, destination);

  const workspace = hydrateLegacyWorkspace(await projectStore.loadWorkspace(projectId));
  workspace.project.explanationTextPath = toPosix(destination);
  await projectStore.saveWorkspace(workspace);
  await projectStore.updateRegistryForWorkspace(workspace);
  return workspace;
});

ipcMain.handle("projects:reanalyze-slide", async (_event, projectId: string, slideId: string) => {
  const workspace = hydrateLegacyWorkspace(await projectStore.loadWorkspace(projectId));
  await reanalyzeSlide({
    workspace,
    slideId
  });
  await projectStore.saveWorkspace(workspace);
  await projectStore.updateRegistryForWorkspace(workspace);
  return workspace;
});

ipcMain.handle("projects:generate-debug-bundle", async (_event, projectId: string) => {
  return generateProjectDebugBundle({
    store: projectStore,
    projectId
  });
});

ipcMain.handle("app:get-paths", async () => ({
  appDataRoot: toPosix(workspaceRoot),
  projectsRoot: toPosix(projectStore.getProjectsRoot())
}));

ipcMain.handle("projects:get-task-progress", async (_event, projectId: string) => {
  return (
    taskProgressByProject.get(projectId) ?? {
      active: false,
      stage: "",
      percent: 0,
      detail: null
    }
  );
});

ipcMain.handle("app:read-image-data-url", async (_event, imagePath: string) => {
  try {
    const buffer = await fs.readFile(imagePath);
    const extension = path.extname(imagePath).toLowerCase();
    const mimeType = extension === ".jpg" || extension === ".jpeg" ? "image/jpeg" : "image/png";
    return `data:${mimeType};base64,${buffer.toString("base64")}`;
  } catch {
    return null;
  }
});

app.whenReady().then(async () => {
  await ensureDir(projectStore.getProjectsRoot());
  await createWindow();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
