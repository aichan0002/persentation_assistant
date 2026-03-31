import path from "node:path";
import { promises as fs } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import JSZip from "jszip";
import {
  createExportJob,
  getNarrationText,
  getSlideDisplayTitle,
  type ExportJob,
  type ExportJobKind,
  type ProjectWorkspaceState,
  type SlideRecord
} from "../../src/shared/models";
import { hydrateLegacyWorkspace } from "./import-service";
import { createProjectStore, ensureDir, toPosix } from "./project-store";
import { ensureSubtitleAssets } from "./tts-service";

const execFileAsync = promisify(execFile);

type ProjectStore = ReturnType<typeof createProjectStore>;
type ProgressReporter = (progress: { stage: string; percent: number; detail?: string | null }) => void;

const FFMEG_CANDIDATES = [
  "C:\\Program Files\\VidJuice\\VidJuice UniTube\\ffmpeg\\ffmpeg.exe",
  "C:\\Program Files (x86)\\VidJuice\\VidJuice UniTube\\ffmpeg\\ffmpeg.exe",
  "ffmpeg.exe"
];

const formatExportStamp = () => {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  const second = String(date.getSeconds()).padStart(2, "0");
  return `${year}${month}${day}-${hour}${minute}${second}`;
};

const padSlideNumber = (slideNumber: number) => String(slideNumber).padStart(3, "0");

const fileExists = async (filePath: string | null | undefined) => {
  if (!filePath) {
    return false;
  }
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

const updateJob = (
  workspace: ProjectWorkspaceState,
  job: ExportJob,
  patch: Partial<Pick<ExportJob, "status" | "outputPath" | "detail" | "errorMessage">>
) => {
  const nextJob = {
    ...job,
    ...patch
  };
  workspace.exportJobs = [nextJob, ...workspace.exportJobs.filter((item) => item.id !== job.id)].slice(0, 20);
  return nextJob;
};

const saveWorkspace = async (store: ProjectStore, workspace: ProjectWorkspaceState) => {
  await store.saveWorkspace(workspace);
  await store.updateRegistryForWorkspace(workspace);
};

const createJobWorkspace = async (store: ProjectStore, projectId: string, kind: ExportJobKind) => {
  const workspace = hydrateLegacyWorkspace(await store.loadWorkspace(projectId));
  const job = updateJob(workspace, createExportJob(projectId, kind), {
    status: "running",
    detail: "準備匯出"
  });
  await saveWorkspace(store, workspace);
  return { workspace, job };
};

const finalizeJob = async (input: {
  store: ProjectStore;
  workspace: ProjectWorkspaceState;
  job: ExportJob;
  status: "completed" | "failed";
  outputPath?: string | null;
  detail?: string | null;
  errorMessage?: string | null;
}) => {
  const { store, workspace, job, status, outputPath = null, detail = null, errorMessage = null } = input;
  updateJob(workspace, job, {
    status,
    outputPath,
    detail,
    errorMessage
  });
  await saveWorkspace(store, workspace);
};

const getExportRoot = async (projectDir: string, folderName: string) => {
  const outputDir = path.join(projectDir, "exports", folderName, formatExportStamp());
  await ensureDir(outputDir);
  return outputDir;
};

const getReadySlides = (slides: SlideRecord[]) =>
  slides.filter((slide) => slide.audioAsset.status === "ready" && Boolean(slide.audioAsset.filePath));

const copyIfPresent = async (sourcePath: string | null, destinationPath: string) => {
  if (!sourcePath) {
    return;
  }
  if (!(await fileExists(sourcePath))) {
    return;
  }
  await fs.copyFile(sourcePath, destinationPath);
};

const buildSlideScriptBlock = (slide: SlideRecord) => {
  const transcript = getNarrationText(slide);
  const durationSeconds = slide.audioAsset.durationMs
    ? (slide.audioAsset.durationMs / 1000).toFixed(1)
    : `${slide.analysisResult.structuredFields.recommendedDurationSeconds}`;

  return [
    `第 ${slide.slideNumber} 頁｜${getSlideDisplayTitle(slide)}`,
    `建議時長：${durationSeconds} 秒`,
    "",
    transcript,
    ""
  ].join("\n");
};

const resolveFfmpegPath = async () => {
  for (const candidate of FFMEG_CANDIDATES) {
    if (candidate === "ffmpeg.exe") {
      return candidate;
    }
    if (await fileExists(candidate)) {
      return candidate;
    }
  }

  throw new Error("找不到 ffmpeg，可用的影片匯出路徑未安裝。");
};

const escapeSubtitleFilterPath = (filePath: string) =>
  filePath.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");

const writeConcatList = async (segmentPaths: string[], outputPath: string) => {
  const content = segmentPaths
    .map((segmentPath) => `file '${segmentPath.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
    .join("\n");
  await fs.writeFile(outputPath, content, "utf-8");
};

const zipDirectory = async (zip: JSZip, sourceDir: string, zipFolder: JSZip, excludedPaths: Set<string>) => {
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  const sortedEntries = entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of sortedEntries) {
    const fullPath = path.join(sourceDir, entry.name);
    if (excludedPaths.has(fullPath)) {
      continue;
    }

    if (entry.isDirectory()) {
      const child = zipFolder.folder(entry.name);
      if (child) {
        await zipDirectory(zip, fullPath, child, excludedPaths);
      }
      continue;
    }

    const buffer = await fs.readFile(fullPath);
    zipFolder.file(entry.name, buffer);
  }
};

export const exportPerSlideAudioFiles = async (input: {
  store: ProjectStore;
  projectId: string;
  reportProgress?: ProgressReporter;
}) => {
  const { store, projectId, reportProgress } = input;
  const { workspace, job } = await createJobWorkspace(store, projectId, "audio-files");
  const readySlides = getReadySlides(workspace.slides);

  if (readySlides.length === 0) {
    await finalizeJob({
      store,
      workspace,
      job,
      status: "failed",
      detail: "沒有可匯出的旁白音檔",
      errorMessage: "請先產生至少一頁旁白。"
    });
    throw new Error("請先產生至少一頁旁白。");
  }

  const outputDir = await getExportRoot(store.getProjectDir(projectId), "audio");

  for (let index = 0; index < readySlides.length; index += 1) {
    const slide = readySlides[index];
    const baseName = `slide-${padSlideNumber(slide.slideNumber)}`;
    reportProgress?.({
      stage: "匯出音檔",
      percent: Math.round(((index + 1) / readySlides.length) * 100),
      detail: `第 ${slide.slideNumber} 頁`
    });

    await copyIfPresent(slide.audioAsset.filePath, path.join(outputDir, `${baseName}.wav`));
    await copyIfPresent(slide.subtitleAsset.srtPath, path.join(outputDir, `${baseName}.srt`));
    await copyIfPresent(slide.subtitleAsset.vttPath, path.join(outputDir, `${baseName}.vtt`));
  }

  await finalizeJob({
    store,
    workspace,
    job,
    status: "completed",
    outputPath: toPosix(outputDir),
    detail: `已匯出 ${readySlides.length} 份音檔`
  });

  return {
    workspace,
    outputPath: toPosix(outputDir)
  };
};

export const exportScripts = async (input: {
  store: ProjectStore;
  projectId: string;
  reportProgress?: ProgressReporter;
}) => {
  const { store, projectId, reportProgress } = input;
  const { workspace, job } = await createJobWorkspace(store, projectId, "scripts");
  const outputDir = await getExportRoot(store.getProjectDir(projectId), "scripts");
  const perSlideDir = path.join(outputDir, "per-slide");
  await ensureDir(perSlideDir);

  const printableMarkdown: string[] = [`# ${workspace.project.name} 講稿`, ""];
  const printableText: string[] = [`${workspace.project.name} 講稿`, ""];

  for (let index = 0; index < workspace.slides.length; index += 1) {
    const slide = workspace.slides[index];
    const block = buildSlideScriptBlock(slide);
    const fileName = `slide-${padSlideNumber(slide.slideNumber)}.txt`;

    reportProgress?.({
      stage: "匯出講稿",
      percent: Math.round(((index + 1) / workspace.slides.length) * 100),
      detail: `第 ${slide.slideNumber} 頁`
    });

    await fs.writeFile(path.join(perSlideDir, fileName), block, "utf-8");
    printableMarkdown.push(`## 第 ${slide.slideNumber} 頁｜${getSlideDisplayTitle(slide)}`, "", getNarrationText(slide), "");
    printableText.push(block);
  }

  await fs.writeFile(path.join(outputDir, "printable-script.md"), printableMarkdown.join("\n"), "utf-8");
  await fs.writeFile(path.join(outputDir, "printable-script.txt"), printableText.join("\n"), "utf-8");

  await finalizeJob({
    store,
    workspace,
    job,
    status: "completed",
    outputPath: toPosix(outputDir),
    detail: `已匯出 ${workspace.slides.length} 份逐頁講稿`
  });

  return {
    workspace,
    outputPath: toPosix(outputDir)
  };
};

export const exportProjectPackage = async (input: {
  store: ProjectStore;
  projectId: string;
  reportProgress?: ProgressReporter;
}) => {
  const { store, projectId, reportProgress } = input;
  const { workspace, job } = await createJobWorkspace(store, projectId, "project-package");
  const projectDir = store.getProjectDir(projectId);
  const outputDir = await getExportRoot(projectDir, "packages");
  const outputPath = path.join(outputDir, `${workspace.project.name.replace(/[<>:"/\\|?*]+/g, "_") || projectId}.zip`);
  const zip = new JSZip();
  const zipRoot = zip.folder(workspace.project.id);

  if (!zipRoot) {
    throw new Error("無法建立專案封裝。");
  }

  reportProgress?.({
    stage: "封裝專案資料",
    percent: 35,
    detail: workspace.project.name
  });

  const excludedPaths = new Set<string>([outputPath]);
  await zipDirectory(zip, projectDir, zipRoot, excludedPaths);

  reportProgress?.({
    stage: "寫出專案封裝",
    percent: 80,
    detail: path.basename(outputPath)
  });

  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 }
  });
  await fs.writeFile(outputPath, buffer);

  await finalizeJob({
    store,
    workspace,
    job,
    status: "completed",
    outputPath: toPosix(outputPath),
    detail: "專案封裝完成"
  });

  reportProgress?.({
    stage: "專案封裝完成",
    percent: 100,
    detail: path.basename(outputPath)
  });

  return {
    workspace,
    outputPath: toPosix(outputPath)
  };
};

export const exportFinalVideo = async (input: {
  store: ProjectStore;
  projectId: string;
  reportProgress?: ProgressReporter;
}) => {
  const { store, projectId, reportProgress } = input;
  let { workspace, job } = await createJobWorkspace(store, projectId, "video");
  workspace = await ensureSubtitleAssets({ store, projectId });
  job = workspace.exportJobs.find((item) => item.id === job.id) ?? job;

  const ffmpegPath = await resolveFfmpegPath();
  const readySlides = workspace.slides.filter(
    (slide) =>
      Boolean(slide.imagePath) &&
      slide.audioAsset.status === "ready" &&
      Boolean(slide.audioAsset.filePath) &&
      Boolean(slide.subtitleAsset.srtPath)
  );

  if (readySlides.length === 0) {
    await finalizeJob({
      store,
      workspace,
      job,
      status: "failed",
      detail: "沒有可匯出的影片片段",
      errorMessage: "請先確保投影片已有預覽圖、旁白音檔與字幕。"
    });
    throw new Error("請先確保投影片已有預覽圖、旁白音檔與字幕。");
  }

  const outputDir = await getExportRoot(store.getProjectDir(projectId), "video");
  const segmentDir = path.join(outputDir, "segments");
  const concatListPath = path.join(outputDir, "segments.txt");
  const finalVideoPath = path.join(outputDir, "final-voiceover-video.mp4");
  await ensureDir(segmentDir);

  const segmentPaths: string[] = [];

  for (let index = 0; index < readySlides.length; index += 1) {
    const slide = readySlides[index];
    const segmentPath = path.join(segmentDir, `slide-${padSlideNumber(slide.slideNumber)}.mp4`);
    const subtitlePath = slide.subtitleAsset.srtPath;
    const imagePath = slide.imagePath;
    const audioPath = slide.audioAsset.filePath;

    if (!subtitlePath || !imagePath || !audioPath) {
      continue;
    }

    reportProgress?.({
      stage: "產生影片片段",
      percent: Math.round(((index + 1) / (readySlides.length + 1)) * 80),
      detail: `第 ${slide.slideNumber} 頁`
    });

    const videoFilter = [
      "scale=1920:1080:force_original_aspect_ratio=decrease",
      "pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=white",
      `subtitles='${escapeSubtitleFilterPath(subtitlePath)}'`
    ].join(",");

    await execFileAsync(
      ffmpegPath,
      [
        "-y",
        "-loop",
        "1",
        "-framerate",
        "1",
        "-i",
        imagePath,
        "-i",
        audioPath,
        "-vf",
        videoFilter,
        "-r",
        "30",
        "-shortest",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-tune",
        "stillimage",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        segmentPath
      ],
      {
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024
      }
    );

    segmentPaths.push(segmentPath);
  }

  await writeConcatList(segmentPaths, concatListPath);

  reportProgress?.({
    stage: "合併最終影片",
    percent: 90,
    detail: path.basename(finalVideoPath)
  });

  await execFileAsync(
    ffmpegPath,
    [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatListPath,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      finalVideoPath
    ],
    {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024
    }
  );

  await finalizeJob({
    store,
    workspace,
    job,
    status: "completed",
    outputPath: toPosix(finalVideoPath),
    detail: `已輸出 ${readySlides.length} 段投影片影片`
  });

  reportProgress?.({
    stage: "影片匯出完成",
    percent: 100,
    detail: path.basename(finalVideoPath)
  });

  return {
    workspace,
    outputPath: toPosix(finalVideoPath)
  };
};
