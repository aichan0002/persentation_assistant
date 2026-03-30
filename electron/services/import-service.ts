import path from "node:path";
import { promises as fs } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";
import { GlobalFonts, createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import { pdfToPng } from "pdf-to-png-converter";
import {
  createImportedSlideRecord,
  createProjectDraft,
  createEmptyAnalysisResult,
  createEmptyUserEdit,
  type AnalyzeSlideInput,
  type ProjectWorkspaceState,
  type SlideRecord,
  type SourceType
} from "../../src/shared/models";
import { defaultAnalysisProvider, readProjectExplanation, type SlideAnalysisProvider } from "./analysis-service";
import { createProjectStore, ensureDir, toPosix } from "./project-store";

const importEsm = async <T>(specifier: string): Promise<T> =>
  Function("s", "return import(s)")(specifier) as Promise<T>;

const execFileAsync = promisify(execFile);
const POWERSHELL_PATH = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const PPTX_FONT_DIRS = ["C:/Windows/Fonts"];

const PPTX_FONT_MAPPING: Record<string, string> = {
  Calibri: "Microsoft JhengHei",
  "Calibri Light": "Microsoft JhengHei",
  Arial: "Microsoft JhengHei",
  "Arial Unicode MS": "Microsoft JhengHei",
  "Microsoft JhengHei": "Microsoft JhengHei",
  "Microsoft JhengHei UI": "Microsoft JhengHei",
  "微軟正黑體": "Microsoft JhengHei",
  "微軟正黑體 Light": "Microsoft JhengHei",
  "新細明體": "PMingLiU",
  PMingLiU: "PMingLiU",
  MingLiU: "MingLiU",
  "細明體": "MingLiU",
  DFKaiSB: "DFKai-SB",
  "標楷體": "DFKai-SB",
  SimSun: "Microsoft JhengHei",
  SimHei: "Microsoft JhengHei",
  "Noto Sans CJK TC": "Microsoft JhengHei",
  "Noto Serif CJK TC": "PMingLiU",
  "PingFang TC": "Microsoft JhengHei",
  "Heiti TC": "Microsoft JhengHei"
};

type ProgressReporter = (progress: { stage: string; percent: number; detail?: string | null }) => void;
type ProjectStore = ReturnType<typeof createProjectStore>;

type SlideTextExtraction = {
  slideNumber: number;
  text: string;
  title: string;
  rawXmlPath?: string | null;
};

type SlideImageAsset = {
  slideNumber: number;
  imagePath: string;
  width: number;
  height: number;
};

type ImageRenderResult = {
  renderer: "powerpoint" | "library" | "fallback-text" | "pdf";
  slides: SlideImageAsset[];
  details?: string | null;
};

type ImportDebugReport = {
  createdAt: string;
  sourceType: Exclude<SourceType, null>;
  sourcePath: string;
  copiedSourcePath: string;
  textExtractionMethod: string;
  imageRenderer: ImageRenderResult["renderer"];
  imageRendererDetails: string | null;
  slideCount: number;
  slides: Array<{
    slideNumber: number;
    title: string;
    textPreview: string;
    textLength: number;
    textContainsMarkup: boolean;
    rawXmlPath: string | null;
    imagePath: string | null;
  }>;
};

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  processEntities: true,
  trimValues: false
});

const normalizeSourceType = (sourcePath: string, sourceType?: SourceType): Exclude<SourceType, null> => {
  const lowerPath = sourcePath.toLowerCase();
  if (lowerPath.endsWith(".pdf")) {
    return "pdf";
  }
  if (lowerPath.endsWith(".pptx")) {
    return "pptx";
  }
  if (sourceType === "pdf" || sourceType === "pptx") {
    return sourceType;
  }
  throw new Error(`Unsupported file type: ${sourcePath}`);
};

const decodeXmlEntities = (value: string) =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");

const stripMarkup = (value: string) =>
  value
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const normalizeExtractedText = (value: string) =>
  stripMarkup(decodeXmlEntities(value))
    .replace(/\u0000/g, "")
    .replace(/\s+/g, " ")
    .trim();

const collectPptxTextRuns = (node: unknown, output: string[]) => {
  if (!node) {
    return;
  }

  if (Array.isArray(node)) {
    node.forEach((item) => collectPptxTextRuns(item, output));
    return;
  }

  if (typeof node !== "object") {
    return;
  }

  for (const [key, value] of Object.entries(node)) {
    if (key === "a:t") {
      const values = Array.isArray(value) ? value : [value];
      values.forEach((item) => {
        if (typeof item === "string") {
          const cleaned = normalizeExtractedText(item);
          if (cleaned) {
            output.push(cleaned);
          }
        }
      });
      continue;
    }

    collectPptxTextRuns(value, output);
  }
};

const getPptxSlideText = async (sourcePath: string, rawXmlOutputDir?: string) => {
  const buffer = await fs.readFile(sourcePath);
  const zip = await JSZip.loadAsync(buffer);
  const slideEntries = Object.keys(zip.files)
    .filter((fileName) => /^ppt\/slides\/slide\d+\.xml$/i.test(fileName))
    .sort((left, right) => {
      const leftNumber = Number(left.match(/slide(\d+)\.xml/i)?.[1] ?? "0");
      const rightNumber = Number(right.match(/slide(\d+)\.xml/i)?.[1] ?? "0");
      return leftNumber - rightNumber;
    });

  if (rawXmlOutputDir) {
    await ensureDir(rawXmlOutputDir);
  }

  const output: SlideTextExtraction[] = [];

  for (const entryName of slideEntries) {
    const slideNumber = Number(entryName.match(/slide(\d+)\.xml/i)?.[1] ?? "0");
    const xmlBuffer = await zip.files[entryName].async("nodebuffer");
    const xml = new TextDecoder("utf-8").decode(xmlBuffer);
    const rawXmlPath = rawXmlOutputDir ? path.join(rawXmlOutputDir, `slide-${slideNumber}.xml`) : null;

    if (rawXmlPath) {
      await fs.writeFile(rawXmlPath, xml, "utf-8");
    }

    const parsed = xmlParser.parse(xml);
    const cleanedLines: string[] = [];
    collectPptxTextRuns(parsed, cleanedLines);
    const title = cleanedLines[0] ?? `Slide ${slideNumber}`;

    output.push({
      slideNumber,
      title,
      text: cleanedLines.join("\n"),
      rawXmlPath
    });
  }

  return output;
};

const normalizePowerPointExportName = (fileName: string) => {
  const match = fileName.match(/(\d+)/);
  return match ? Number(match[1]) : Number.NaN;
};

const renderPptxSlidesWithPowerPoint = async (sourcePath: string, outputDir: string) => {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$src=$args[0]",
    "$out=$args[1]",
    "New-Item -ItemType Directory -Path $out -Force | Out-Null",
    "$ppt = New-Object -ComObject PowerPoint.Application",
    "$ppt.Visible = -1",
    "$pres = $ppt.Presentations.Open($src, $false, $true, $false)",
    "$pres.Export($out, 'PNG', 1600, 900)",
    "$pres.Close()",
    "$ppt.Quit()"
  ].join(";");

  await execFileAsync(
    POWERSHELL_PATH,
    ["-NoProfile", "-NonInteractive", "-Command", script, sourcePath, outputDir],
    { windowsHide: true, maxBuffer: 10 * 1024 * 1024 }
  );

  const files = await fs.readdir(outputDir);
  const imageFiles = files
    .filter((fileName) => fileName.toLowerCase().endsWith(".png"))
    .map((fileName) => ({
      sourceName: fileName,
      slideNumber: normalizePowerPointExportName(fileName)
    }))
    .filter((entry) => Number.isFinite(entry.slideNumber))
    .sort((left, right) => left.slideNumber - right.slideNumber);

  const results: SlideImageAsset[] = [];

  for (const entry of imageFiles) {
    const originalPath = path.join(outputDir, entry.sourceName);
    const normalizedPath = path.join(outputDir, `slide-${entry.slideNumber}.png`);
    if (originalPath !== normalizedPath) {
      await fs.rename(originalPath, normalizedPath).catch(async () => {
        await fs.copyFile(originalPath, normalizedPath);
        await fs.unlink(originalPath);
      });
    }

    results.push({
      slideNumber: entry.slideNumber,
      imagePath: normalizedPath,
      width: 1600,
      height: 900
    });
  }

  if (results.length === 0) {
    throw new Error("PowerPoint export produced no slide images.");
  }

  return results;
};

const renderPptxSlidesWithLibrary = async (sourcePath: string, outputDir: string) => {
  const { convertPptxToPng } = await importEsm<typeof import("pptx-glimpse")>("pptx-glimpse");
  const input = await fs.readFile(sourcePath);
  const images = await convertPptxToPng(input, {
    width: 1600,
    logLevel: "warn",
    fontDirs: PPTX_FONT_DIRS,
    fontMapping: PPTX_FONT_MAPPING
  });

  const results: SlideImageAsset[] = [];

  for (const image of images) {
    const filePath = path.join(outputDir, `slide-${image.slideNumber}.png`);
    await fs.writeFile(filePath, image.png);
    results.push({
      slideNumber: image.slideNumber,
      imagePath: filePath,
      width: image.width,
      height: image.height
    });
  }

  return results;
};

const renderPptxSlides = async (sourcePath: string, outputDir: string): Promise<ImageRenderResult> => {
  try {
    const slides = await renderPptxSlidesWithPowerPoint(sourcePath, outputDir);
    return {
      renderer: "powerpoint",
      slides,
      details: "使用本機 PowerPoint COM 匯出 PNG"
    };
  } catch (powerPointError) {
    const slides = await renderPptxSlidesWithLibrary(sourcePath, outputDir);
    return {
      renderer: "library",
      slides,
      details: `PowerPoint COM 匯出失敗，改用 library renderer：${
        powerPointError instanceof Error ? powerPointError.message : String(powerPointError)
      }`
    };
  }
};

const wrapText = (context: SKRSContext2D, text: string, maxWidth: number) => {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let currentLine = "";

  for (const word of words) {
    const nextLine = currentLine ? `${currentLine} ${word}` : word;
    if (context.measureText(nextLine).width > maxWidth && currentLine) {
      lines.push(currentLine);
      currentLine = word;
    } else {
      currentLine = nextLine;
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines;
};

const renderFallbackTextImages = async (
  slidesText: SlideTextExtraction[],
  outputDir: string,
  sourceLabel: string
) => {
  const family = GlobalFonts.has("Microsoft JhengHei") ? "Microsoft JhengHei" : GlobalFonts.has("Arial") ? "Arial" : "sans-serif";
  const width = 1600;
  const height = 900;
  const results: SlideImageAsset[] = [];

  for (const slideText of slidesText) {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#f4f7fb";
    context.fillRect(0, 0, width, height);

    context.fillStyle = "#1f3b63";
    context.font = `bold 48px ${family}`;
    context.fillText(`Slide ${slideText.slideNumber}`, 80, 90);

    context.fillStyle = "#15304c";
    context.font = `bold 40px ${family}`;
    const titleLines = wrapText(context, slideText.title || `Slide ${slideText.slideNumber}`, 1440);
    titleLines.slice(0, 2).forEach((line, index) => {
      context.fillText(line, 80, 180 + index * 54);
    });

    context.fillStyle = "#4e6378";
    context.font = `24px ${family}`;
    context.fillText(`Fallback preview generated from extracted text (${sourceLabel})`, 80, 300);

    context.fillStyle = "#223548";
    context.font = `28px ${family}`;
    const bodyLines = wrapText(context, slideText.text || "No extracted text found.", 1440);
    bodyLines.slice(0, 14).forEach((line, index) => {
      context.fillText(line, 80, 380 + index * 38);
    });

    const filePath = path.join(outputDir, `slide-${slideText.slideNumber}.png`);
    await fs.writeFile(filePath, canvas.toBuffer("image/png"));
    results.push({
      slideNumber: slideText.slideNumber,
      imagePath: filePath,
      width,
      height
    });
  }

  return results;
};

const renderPdfSlides = async (sourcePath: string, outputDir: string): Promise<ImageRenderResult> => {
  const outputFolder = path.isAbsolute(outputDir) ? path.relative(process.cwd(), outputDir) : outputDir;
  const pngPages = await pdfToPng(sourcePath, {
    outputFolder,
    outputFileMaskFunc: (pageNumber) => `slide-${pageNumber}.png`,
    viewportScale: 2,
    useSystemFonts: false,
    disableFontFace: true,
    processPagesInParallel: true,
    concurrencyLimit: 4,
    returnPageContent: false
  });

  return {
    renderer: "pdf",
    details: "使用 pdf-to-png-converter 轉圖",
    slides: pngPages.map((page) => ({
      slideNumber: page.pageNumber,
      imagePath: path.isAbsolute(page.path) ? page.path : path.join(process.cwd(), page.path),
      width: page.width,
      height: page.height
    }))
  };
};

const extractPdfText = async (sourcePath: string) => {
  const pdfjs = await importEsm<typeof import("pdfjs-dist/legacy/build/pdf.mjs")>("pdfjs-dist/legacy/build/pdf.mjs");
  const source = await fs.readFile(sourcePath);
  const document = await pdfjs.getDocument({
    data: new Uint8Array(source),
    useWorkerFetch: false,
    isEvalSupported: false
  }).promise;

  const pages: SlideTextExtraction[] = [];

  for (let pageIndex = 1; pageIndex <= document.numPages; pageIndex += 1) {
    const page = await document.getPage(pageIndex);
    const textContent = await page.getTextContent();
    const lines = textContent.items
      .map((item) => ("str" in item ? String(item.str).trim() : ""))
      .filter(Boolean);

    pages.push({
      slideNumber: pageIndex,
      text: lines.join("\n"),
      title: lines[0] ?? `Page ${pageIndex}`
    });
  }

  return pages;
};

const writeExtractedTextFiles = async (slidesText: SlideTextExtraction[], textDir: string) => {
  const output = new Map<
    number,
    { slideNumber: number; title: string; text: string; textPath: string | null; rawXmlPath?: string | null }
  >();

  for (const slideText of slidesText) {
    const textPath = path.join(textDir, `slide-${slideText.slideNumber}.txt`);
    await fs.writeFile(textPath, slideText.text, "utf-8");
    output.set(slideText.slideNumber, {
      slideNumber: slideText.slideNumber,
      title: slideText.title,
      text: slideText.text,
      textPath,
      rawXmlPath: slideText.rawXmlPath ?? null
    });
  }

  return output;
};

const writeImportDebugReport = async (input: {
  analysisDir: string;
  sourceType: Exclude<SourceType, null>;
  sourcePath: string;
  copiedSourcePath: string;
  textEntries: SlideTextExtraction[];
  imageRenderResult: ImageRenderResult;
}) => {
  const { analysisDir, sourceType, sourcePath, copiedSourcePath, textEntries, imageRenderResult } = input;
  await ensureDir(analysisDir);

  const imageMap = new Map(imageRenderResult.slides.map((slide) => [slide.slideNumber, slide]));
  const report: ImportDebugReport = {
    createdAt: new Date().toISOString(),
    sourceType,
    sourcePath: toPosix(sourcePath),
    copiedSourcePath: toPosix(copiedSourcePath),
    textExtractionMethod: sourceType === "pptx" ? "fast-xml-parser + a:t traversal" : "pdfjs text extraction",
    imageRenderer: imageRenderResult.renderer,
    imageRendererDetails: imageRenderResult.details ?? null,
    slideCount: Math.max(textEntries.length, imageRenderResult.slides.length),
    slides: textEntries.map((entry) => ({
      slideNumber: entry.slideNumber,
      title: entry.title,
      textPreview: entry.text.slice(0, 800),
      textLength: entry.text.length,
      textContainsMarkup: /<[^>]+>/.test(entry.text),
      rawXmlPath: entry.rawXmlPath ? toPosix(entry.rawXmlPath) : null,
      imagePath: imageMap.get(entry.slideNumber)?.imagePath ? toPosix(imageMap.get(entry.slideNumber)!.imagePath) : null
    }))
  };

  const reportPath = path.join(analysisDir, "import-debug.json");
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2), "utf-8");
  return reportPath;
};

const buildSlideRecords = async (input: {
  projectId: string;
  sourceType: SourceType;
  sourcePath: string;
  slidesImagesDir: string;
  slidesTextDir: string;
  analysisDir: string;
  reportProgress?: ProgressReporter;
}) => {
  const { projectId, sourceType, sourcePath, slidesImagesDir, slidesTextDir, analysisDir, reportProgress } = input;
  const resolvedSourceType = normalizeSourceType(sourcePath, sourceType);
  await ensureDir(slidesImagesDir);
  await ensureDir(slidesTextDir);
  await ensureDir(analysisDir);

  reportProgress?.({
    stage: "解析投影片文字",
    percent: resolvedSourceType === "pptx" ? 20 : 15,
    detail: path.basename(sourcePath)
  });
  const textEntries =
    resolvedSourceType === "pptx"
      ? await getPptxSlideText(sourcePath, path.join(analysisDir, "raw-slide-xml"))
      : await extractPdfText(sourcePath);

  reportProgress?.({
    stage: "寫入抽取文字",
    percent: resolvedSourceType === "pptx" ? 35 : 30,
    detail: `共 ${textEntries.length} 頁`
  });
  const textMap = await writeExtractedTextFiles(textEntries, slidesTextDir);

  reportProgress?.({
    stage: "產生頁面圖片",
    percent: resolvedSourceType === "pptx" ? 60 : 55,
    detail: resolvedSourceType === "pptx" ? "優先使用 PowerPoint 原生輸出" : "使用 PDF 轉圖流程"
  });
  const imageRenderResult =
    resolvedSourceType === "pptx"
      ? await renderPptxSlides(sourcePath, slidesImagesDir).catch(async (error) => ({
          renderer: "fallback-text" as const,
          details: `PPTX 圖片匯出失敗，改用文字 fallback：${error instanceof Error ? error.message : String(error)}`,
          slides: await renderFallbackTextImages(textEntries, slidesImagesDir, path.basename(sourcePath))
        }))
      : await renderPdfSlides(sourcePath, slidesImagesDir);

  await writeImportDebugReport({
    analysisDir,
    sourceType: resolvedSourceType,
    sourcePath,
    copiedSourcePath: sourcePath,
    textEntries,
    imageRenderResult
  });

  const imageEntries = imageRenderResult.slides;
  const imageMap = new Map(imageEntries.map((entry) => [entry.slideNumber, entry]));
  const totalSlideCount = Math.max(
    textEntries.length,
    imageEntries.length,
    ...Array.from(textMap.keys()),
    ...Array.from(imageMap.keys())
  );

  const slides: SlideRecord[] = [];

  for (let slideNumber = 1; slideNumber <= totalSlideCount; slideNumber += 1) {
    const textEntry = textMap.get(slideNumber);
    const imageEntry = imageMap.get(slideNumber);
    const title = textEntry?.title ?? `Slide ${slideNumber}`;

    const slide = createImportedSlideRecord({
      projectId,
      slideNumber,
      title,
      sourceText: textEntry?.text ?? "",
      sourceTextPath: textEntry ? toPosix(textEntry.textPath ?? "") : null,
      imagePath: imageEntry ? toPosix(imageEntry.imagePath) : null,
      imageWidth: imageEntry?.width ?? null,
      imageHeight: imageEntry?.height ?? null
    });

    slide.audioAsset.slideId = slide.id;
    slides.push(slide);
  }

  return slides;
};

export const analyzeSlides = async (
  workspace: ProjectWorkspaceState,
  provider: SlideAnalysisProvider = defaultAnalysisProvider,
  reportProgress?: ProgressReporter
) => {
  const explanation = await readProjectExplanation(workspace.project.explanationTextPath);
  const total = Math.max(1, workspace.slides.length);

  for (let index = 0; index < workspace.slides.length; index += 1) {
    const slide = workspace.slides[index];
    reportProgress?.({
      stage: "分析頁面內容",
      percent: 75 + Math.round(((index + 1) / total) * 20),
      detail: `第 ${slide.slideNumber} 頁`
    });

    const input: AnalyzeSlideInput = {
      slideNumber: slide.slideNumber,
      slideTitle: slide.title,
      slideImagePath: slide.imagePath,
      extractedText: slide.sourceText,
      optionalProjectExplanation: explanation
    };

    try {
      slide.analysisResult = await provider.analyzeSlide(input);
    } catch (error) {
      slide.analysisResult = {
        ...createEmptyAnalysisResult(slide.slideNumber, slide.title),
        provider: provider.id,
        status: "failed",
        summary: "分析失敗。",
        createdAt: new Date().toISOString(),
        errorMessage: error instanceof Error ? error.message : "未知分析錯誤"
      };
    }
  }

  workspace.project.analysisProvider = provider.id;
  return workspace;
};

export const importProjectSource = async (input: {
  store: ProjectStore;
  projectId: string;
  sourcePath: string;
  sourceType: SourceType;
  provider?: SlideAnalysisProvider;
  reportProgress?: ProgressReporter;
}) => {
  const { store, projectId, sourcePath, sourceType, provider = defaultAnalysisProvider, reportProgress } = input;
  const resolvedSourceType = normalizeSourceType(sourcePath, sourceType);
  const sourceName = path.basename(sourcePath);
  const projectDir = store.getProjectDir(projectId);
  const sourceDir = path.join(projectDir, "source");
  const sourceFilePath = path.join(sourceDir, sourceName);
  const slidesImagesDir = path.join(projectDir, "slides", "images");
  const slidesTextDir = path.join(projectDir, "slides", "text");
  const analysisDir = path.join(projectDir, "analysis");

  await ensureDir(sourceDir);
  reportProgress?.({
    stage: "準備專案資料夾",
    percent: 5,
    detail: null
  });
  await store.clearProjectDerivedAssets(projectId);
  reportProgress?.({
    stage: "複製來源檔案",
    percent: 10,
    detail: sourceName
  });
  await fs.copyFile(sourcePath, sourceFilePath);

  const workspace = await store.loadWorkspace(projectId);
  workspace.project.sourceFiles = [toPosix(sourceFilePath)];
  workspace.project.sourceType = resolvedSourceType;
  workspace.project.analysisProvider = provider.id;

  workspace.slides = await buildSlideRecords({
    projectId,
    sourceType: resolvedSourceType,
    sourcePath: sourceFilePath,
    slidesImagesDir,
    slidesTextDir,
    analysisDir,
    reportProgress
  });

  workspace.selectedSlideId = workspace.slides[0]?.id ?? null;
  await analyzeSlides(workspace, provider, reportProgress);

  reportProgress?.({
    stage: "匯入完成",
    percent: 100,
    detail: `共 ${workspace.slides.length} 頁`
  });

  await store.saveWorkspace(workspace);
  await store.updateRegistryForWorkspace(workspace);
  return workspace;
};

export const generateProjectDebugBundle = async (input: {
  store: ProjectStore;
  projectId: string;
}) => {
  const { store, projectId } = input;
  const workspace = hydrateLegacyWorkspace(await store.loadWorkspace(projectId));
  const projectDir = store.getProjectDir(projectId);
  const analysisDir = path.join(projectDir, "analysis");
  const debugDir = path.join(analysisDir, "manual-debug-export");
  await fs.rm(debugDir, { recursive: true, force: true });
  await ensureDir(debugDir);

  const sourcePath = workspace.project.sourceFiles[0] ?? "";
  const sourceType = normalizeSourceType(sourcePath, workspace.project.sourceType);
  const reportPath = path.join(debugDir, "workspace-debug.json");
  const rawWorkspace = {
    exportedAt: new Date().toISOString(),
    sourceType,
    project: workspace.project,
    slides: workspace.slides.map((slide) => ({
      slideNumber: slide.slideNumber,
      title: slide.title,
      sourceTextPath: slide.sourceTextPath,
      imagePath: slide.imagePath,
      analysisProvider: slide.analysisResult.provider,
      analysisStatus: slide.analysisResult.status,
      touchedFields: slide.userEdit.touchedFields,
      sourceTextPreview: slide.sourceText.slice(0, 1200),
      sourceTextContainsMarkup: /<[^>]+>/.test(slide.sourceText)
    }))
  };
  await fs.writeFile(reportPath, JSON.stringify(rawWorkspace, null, 2), "utf-8");

  if (sourceType === "pptx" && sourcePath) {
    await getPptxSlideText(sourcePath, path.join(debugDir, "raw-slide-xml"));
  }

  return {
    reportPath: toPosix(reportPath),
    debugDir: toPosix(debugDir)
  };
};

export const createInitialWorkspace = async (store: ProjectStore, projectName: string) => {
  const draft = createProjectDraft(projectName);
  await store.createProjectFolders(draft.id);

  const workspace: ProjectWorkspaceState = {
    project: draft,
    slides: [],
    selectedSlideId: null
  };

  await store.saveWorkspace(workspace);
  return workspace;
};

export const reanalyzeSlide = async (input: {
  workspace: ProjectWorkspaceState;
  slideId: string;
  provider?: SlideAnalysisProvider;
}) => {
  const { workspace, slideId, provider = defaultAnalysisProvider } = input;
  const slide = workspace.slides.find((item) => item.id === slideId);
  if (!slide) {
    throw new Error(`Slide ${slideId} not found.`);
  }

  const explanation = await readProjectExplanation(workspace.project.explanationTextPath);
  slide.analysisResult = await provider.analyzeSlide({
    slideNumber: slide.slideNumber,
    slideTitle: slide.title,
    slideImagePath: slide.imagePath,
    extractedText: slide.sourceText,
    optionalProjectExplanation: explanation
  });

  workspace.project.analysisProvider = provider.id;
  return workspace;
};

export const hydrateLegacyWorkspace = (workspace: ProjectWorkspaceState): ProjectWorkspaceState => ({
  ...workspace,
  project: {
    ...workspace.project,
    analysisProvider: workspace.project.analysisProvider ?? "mock-local-analysis"
  },
  slides: workspace.slides.map((slide) => {
    const legacyAnalysis = slide.analysisResult as typeof slide.analysisResult & {
      structuredNotes?: typeof slide.analysisResult.structuredFields;
      status?: "mock" | "idle" | "pending" | "completed" | "failed";
    };
    const legacyUserEdit = slide.userEdit as typeof slide.userEdit & {
      slideObjective?: string;
      keyMessage?: string;
      recommendedNarrationDraft?: string;
      transitionNote?: string;
      visualExplanationNote?: string;
      emphasisTerms?: string;
      possibleAudienceQuestion?: string;
      subtitleText?: string;
      freeformNotes?: string;
    };
    const emptyAnalysis = createEmptyAnalysisResult(slide.slideNumber, slide.title);

    return {
      ...slide,
      sourceTextPath: slide.sourceTextPath ?? null,
      imageWidth: slide.imageWidth ?? null,
      imageHeight: slide.imageHeight ?? null,
      analysisResult: slide.analysisResult?.structuredFields
        ? slide.analysisResult
        : {
            ...emptyAnalysis,
            provider: legacyAnalysis?.provider ?? "mock-local-analysis",
            status:
              (legacyAnalysis?.status as string | undefined) === "mock"
                ? "completed"
                : (legacyAnalysis?.status ?? "idle"),
            summary: legacyAnalysis?.summary ?? "No analysis has been generated yet.",
            createdAt: legacyAnalysis?.createdAt ?? null,
            errorMessage: legacyAnalysis?.errorMessage ?? null,
            structuredFields: legacyAnalysis?.structuredNotes ?? emptyAnalysis.structuredFields
          },
      userEdit: slide.userEdit?.fieldOverrides
        ? slide.userEdit
        : {
            fieldOverrides: legacyUserEdit
              ? {
                  slideObjective: legacyUserEdit.slideObjective,
                  keyMessage: legacyUserEdit.keyMessage,
                  narrationDraft: legacyUserEdit.recommendedNarrationDraft,
                  transitionNote: legacyUserEdit.transitionNote,
                  visualExplanationNote: legacyUserEdit.visualExplanationNote,
                  importantTerms: legacyUserEdit.emphasisTerms,
                  possibleAudienceQuestion: legacyUserEdit.possibleAudienceQuestion,
                  subtitleText: legacyUserEdit.subtitleText,
                  notes: legacyUserEdit.freeformNotes
                }
              : createEmptyUserEdit().fieldOverrides,
            durationSeconds: legacyUserEdit?.durationSeconds ?? null,
            touchedFields: legacyUserEdit
              ? [
                  "slideObjective",
                  "keyMessage",
                  "narrationDraft",
                  "transitionNote",
                  "visualExplanationNote",
                  "importantTerms",
                  "possibleAudienceQuestion",
                  "subtitleText",
                  "notes"
                ]
              : [],
            updatedAt: legacyUserEdit?.updatedAt ?? null
          }
    };
  })
});
