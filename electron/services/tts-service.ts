import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { exec, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  createEmptyAudioAsset,
  createEmptySubtitleAsset,
  getNarrationText,
  type AudioAsset,
  type ProjectWorkspaceState,
  type SlideRecord,
  type SubtitleAsset,
  type SubtitleCue
} from "../../src/shared/models";
import { hydrateLegacyWorkspace } from "./import-service";
import { createProjectStore, ensureDir, toPosix } from "./project-store";

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);
const POWERSHELL_PATH = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const DEFAULT_VOICE_PATTERN = /(Chinese \(Taiwan\)|Hanhan)/i;
const FFPROBE_CANDIDATES = [
  "C:\\Program Files\\VidJuice\\VidJuice UniTube\\ffmpeg\\ffprobe.exe",
  "C:\\Program Files (x86)\\VidJuice\\VidJuice UniTube\\ffmpeg\\ffprobe.exe",
  "ffprobe.exe"
];

type ProjectStore = ReturnType<typeof createProjectStore>;
type ProgressReporter = (progress: { stage: string; percent: number; detail?: string | null }) => void;

export type TtsSynthesisInput = {
  text: string;
  outputPath: string;
};

export type TtsSynthesisResult = {
  provider: string;
  voiceName: string;
  filePath: string;
  durationMs: number;
};

export interface TtsProviderAdapter {
  id: string;
  label: string;
  language: string;
  isAvailable(): Promise<boolean>;
  synthesize(input: TtsSynthesisInput): Promise<TtsSynthesisResult>;
}

const compactText = (value: string) => value.replace(/\s+/g, " ").trim();

const padSlideNumber = (slideNumber: number) => String(slideNumber).padStart(3, "0");
const escapePowerShellLiteral = (value: string) => value.replace(/'/g, "''");

const runPowerShellScript = async (scriptContent: string) => {
  const encodedCommand = Buffer.from(scriptContent, "utf16le").toString("base64");
  return execAsync(
    `"${POWERSHELL_PATH}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedCommand}`,
    {
      maxBuffer: 16 * 1024 * 1024
    }
  );
};

const formatSrtTime = (milliseconds: number) => {
  const total = Math.max(0, Math.round(milliseconds));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1_000);
  const millis = total % 1_000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(
    2,
    "0"
  )},${String(millis).padStart(3, "0")}`;
};

const formatVttTime = (milliseconds: number) => formatSrtTime(milliseconds).replace(",", ".");

const buildSrt = (cues: SubtitleCue[]) =>
  cues
    .map(
      (cue, index) =>
        `${index + 1}\n${formatSrtTime(cue.startMs)} --> ${formatSrtTime(cue.endMs)}\n${cue.text}`
    )
    .join("\n\n");

const buildVtt = (cues: SubtitleCue[]) =>
  `WEBVTT\n\n${cues
    .map((cue) => `${formatVttTime(cue.startMs)} --> ${formatVttTime(cue.endMs)}\n${cue.text}`)
    .join("\n\n")}`;

const splitSubtitleSegments = (value: string) => {
  const normalized = compactText(value);
  if (!normalized) {
    return [];
  }

  const segments: string[] = [];
  let current = "";

  for (const char of normalized) {
    current += char;
    if ("。！？!?；;，,".includes(char)) {
      const segment = current.trim();
      if (segment) {
        segments.push(segment);
      }
      current = "";
    }
  }

  const tail = current.trim();
  if (tail) {
    segments.push(tail);
  }

  if (segments.length <= 1) {
    const fallback = normalized.match(/.{1,18}/gu);
    return fallback?.map((segment) => segment.trim()).filter(Boolean) ?? [normalized];
  }

  return segments;
};

const buildSubtitleCues = (text: string, durationMs: number): SubtitleCue[] => {
  const segments = splitSubtitleSegments(text);
  if (segments.length === 0) {
    return [];
  }

  const totalWeight = segments.reduce((sum, segment) => sum + Math.max(1, segment.replace(/\s+/g, "").length), 0);
  let cursor = 0;

  return segments.map((segment, index) => {
    const segmentWeight = Math.max(1, segment.replace(/\s+/g, "").length);
    const rawDuration = Math.round((durationMs * segmentWeight) / totalWeight);
    const remaining = Math.max(0, durationMs - cursor);
    const safeDuration = index === segments.length - 1 ? remaining : Math.max(400, Math.min(remaining, rawDuration));
    const startMs = cursor;
    const endMs = index === segments.length - 1 ? durationMs : Math.min(durationMs, cursor + safeDuration);
    cursor = endMs;

    return {
      id: `cue_${index + 1}`,
      startMs,
      endMs: Math.max(startMs + 1, endMs),
      text: segment
    };
  });
};

const fileExists = async (filePath: string) => {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

const parseWavDurationMs = async (filePath: string) => {
  const buffer = await fs.readFile(filePath);
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`Unsupported WAV file: ${filePath}`);
  }

  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataOffset = offset + 8;

    if (chunkId === "fmt " && chunkSize >= 8) {
      byteRate = buffer.readUInt32LE(chunkDataOffset + 8);
    }

    if (chunkId === "data") {
      dataSize = chunkSize;
      break;
    }

    offset = chunkDataOffset + chunkSize + (chunkSize % 2);
  }

  if (!byteRate || !dataSize) {
    throw new Error(`Unable to read WAV duration: ${filePath}`);
  }

  return Math.round((dataSize / byteRate) * 1000);
};

const resolveFfprobePath = async () => {
  for (const candidate of FFPROBE_CANDIDATES) {
    if (candidate === "ffprobe.exe") {
      return candidate;
    }
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return null;
};

const probeAudioDurationMs = async (filePath: string) => {
  try {
    return await parseWavDurationMs(filePath);
  } catch {
    const ffprobePath = await resolveFfprobePath();
    if (!ffprobePath) {
      throw new Error(`Unable to read WAV duration: ${filePath}`);
    }

    const { stdout } = await execFileAsync(
      ffprobePath,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath
      ],
      {
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      }
    );

    const durationSeconds = Number.parseFloat(stdout.trim());
    if (!Number.isFinite(durationSeconds)) {
      throw new Error(`Unable to read WAV duration: ${filePath}`);
    }
    return Math.round(durationSeconds * 1000);
  }
};

const createSubtitleAssetFiles = async (input: {
  slide: SlideRecord;
  subtitleDir: string;
  transcript: string;
  durationMs: number;
}): Promise<SubtitleAsset> => {
  const { slide, subtitleDir, transcript, durationMs } = input;
  const baseName = `slide-${padSlideNumber(slide.slideNumber)}`;
  const jsonPath = path.join(subtitleDir, `${baseName}.subtitles.json`);
  const srtPath = path.join(subtitleDir, `${baseName}.srt`);
  const vttPath = path.join(subtitleDir, `${baseName}.vtt`);
  const cues = buildSubtitleCues(transcript, durationMs);
  const createdAt = new Date().toISOString();

  await ensureDir(subtitleDir);
  await fs.writeFile(
    jsonPath,
    JSON.stringify(
      {
        slideId: slide.id,
        slideNumber: slide.slideNumber,
        transcript,
        durationMs,
        cues
      },
      null,
      2
    ),
    "utf-8"
  );
  await fs.writeFile(srtPath, buildSrt(cues), "utf-8");
  await fs.writeFile(vttPath, buildVtt(cues), "utf-8");

  return {
    ...createEmptySubtitleAsset(slide.id),
    slideId: slide.id,
    source: "generated",
    status: "ready",
    filePath: toPosix(jsonPath),
    srtPath: toPosix(srtPath),
    vttPath: toPosix(vttPath),
    cues,
    createdAt,
    errorMessage: null
  };
};

class WindowsSapiTaiwanMandarinProvider implements TtsProviderAdapter {
  readonly id = "windows-sapi-zh-tw";
  readonly label = "Windows SAPI 台灣中文旁白";
  readonly language = "zh-TW";

  private async getVoiceName() {
    const { stdout } = await runPowerShellScript(`
$ErrorActionPreference = 'Stop'
$speaker = New-Object -ComObject SAPI.SpVoice
$voices = $speaker.GetVoices()
for ($i = 0; $i -lt $voices.Count; $i++) {
  $voice = $voices.Item($i)
  $description = $voice.GetDescription()
  if ($description -match 'Chinese \\(Taiwan\\)' -or $description -match 'Hanhan') {
    Write-Output $description
    exit 0
  }
}
exit 1
`);

    return stdout.trim();
  }

  async isAvailable() {
    try {
      return Boolean(await this.getVoiceName());
    } catch {
      return false;
    }
  }

  async synthesize(input: TtsSynthesisInput): Promise<TtsSynthesisResult> {
    const text = compactText(input.text);
    if (!text) {
      throw new Error("旁白稿為空，無法產生語音。");
    }

    await ensureDir(path.dirname(input.outputPath));
    const textBase64 = Buffer.from(text, "utf8").toString("base64");

    const { stdout } = await runPowerShellScript(`
$OutputPath = '${escapePowerShellLiteral(input.outputPath)}'
$ErrorActionPreference = 'Stop'

if (Test-Path -LiteralPath $OutputPath) {
  Remove-Item -LiteralPath $OutputPath -Force
}

$text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${textBase64}'))
$speaker = New-Object -ComObject SAPI.SpVoice
$voices = $speaker.GetVoices()
$selectedVoice = $null

for ($i = 0; $i -lt $voices.Count; $i++) {
  $candidate = $voices.Item($i)
  $description = $candidate.GetDescription()
  if ($description -match 'Chinese \\(Taiwan\\)' -or $description -match 'Hanhan') {
    $selectedVoice = $candidate
    break
  }
}

if ($null -eq $selectedVoice) {
  throw 'No Traditional Chinese Taiwan Mandarin voice available.'
}

$stream = New-Object -ComObject SAPI.SpFileStream
$stream.Format.Type = 22
$stream.Open($OutputPath, 3, $false)
$speaker.Voice = $selectedVoice
$speaker.Rate = 0
$speaker.Volume = 100
$speaker.AudioOutputStream = $stream
[void]$speaker.Speak($text)
[void]$speaker.WaitUntilDone(600000)
$stream.Close()
Write-Output $selectedVoice.GetDescription()
`);

    const durationMs = await probeAudioDurationMs(input.outputPath);
    return {
      provider: this.id,
      voiceName: stdout.trim() || "Traditional Chinese Taiwan Mandarin",
      filePath: input.outputPath,
      durationMs
    };
  }
}

export const defaultTtsProvider: TtsProviderAdapter = new WindowsSapiTaiwanMandarinProvider();

const updateSlideFailure = (slide: SlideRecord, providerId: string, message: string) => {
  slide.audioAsset = {
    ...createEmptyAudioAsset(slide.id),
    slideId: slide.id,
    provider: providerId,
    status: "failed",
    transcript: getNarrationText(slide),
    createdAt: new Date().toISOString(),
    errorMessage: message
  };
  slide.subtitleAsset = {
    ...createEmptySubtitleAsset(slide.id),
    slideId: slide.id,
    source: "generated",
    status: "failed",
    createdAt: new Date().toISOString(),
    errorMessage: message
  };
};

const synthesizeSlideNarration = async (input: {
  slide: SlideRecord;
  narrationDir: string;
  subtitleDir: string;
  provider: TtsProviderAdapter;
}) => {
  const { slide, narrationDir, subtitleDir, provider } = input;
  const transcript = getNarrationText(slide);
  const baseName = `slide-${padSlideNumber(slide.slideNumber)}`;
  const audioPath = path.join(narrationDir, `${baseName}.wav`);
  const createdAt = new Date().toISOString();

  slide.audioAsset = {
    ...createEmptyAudioAsset(slide.id),
    slideId: slide.id,
    provider: provider.id,
    status: "queued",
    transcript,
    createdAt,
    errorMessage: null
  };
  slide.subtitleAsset = {
    ...createEmptySubtitleAsset(slide.id),
    slideId: slide.id,
    source: "generated",
    status: "queued",
    createdAt,
    errorMessage: null
  };

  try {
    const synthesis = await provider.synthesize({
      text: transcript,
      outputPath: audioPath
    });

    slide.audioAsset = {
      ...slide.audioAsset,
      provider: synthesis.provider,
      voiceName: synthesis.voiceName,
      status: "ready",
      filePath: toPosix(synthesis.filePath),
      durationMs: synthesis.durationMs,
      transcript,
      createdAt,
      errorMessage: null
    };

    slide.subtitleAsset = await createSubtitleAssetFiles({
      slide,
      subtitleDir,
      transcript,
      durationMs: synthesis.durationMs
    });
  } catch (error) {
    updateSlideFailure(slide, provider.id, error instanceof Error ? error.message : String(error));
    throw error;
  }
};

const saveWorkspace = async (store: ProjectStore, workspace: ProjectWorkspaceState) => {
  await store.saveWorkspace(workspace);
  await store.updateRegistryForWorkspace(workspace);
};

const generateNarrationBatch = async (input: {
  store: ProjectStore;
  projectId: string;
  slideIds: string[];
  provider?: TtsProviderAdapter;
  reportProgress?: ProgressReporter;
}) => {
  const { store, projectId, slideIds, provider = defaultTtsProvider, reportProgress } = input;
  const workspace = hydrateLegacyWorkspace(await store.loadWorkspace(projectId));
  const projectDir = store.getProjectDir(projectId);
  const narrationDir = path.join(projectDir, "audio", "narration");
  const subtitleDir = path.join(projectDir, "audio", "subtitles");

  await ensureDir(narrationDir);
  await ensureDir(subtitleDir);

  const failures: string[] = [];
  const slides = workspace.slides.filter((slide) => slideIds.includes(slide.id));
  const total = Math.max(1, slides.length);

  for (let index = 0; index < slides.length; index += 1) {
    const slide = slides[index];
    const percent = Math.round(((index + 1) / total) * 100);

    reportProgress?.({
      stage: slides.length === 1 ? "產生頁面旁白" : "批次產生旁白",
      percent: Math.min(95, percent),
      detail: `第 ${slide.slideNumber} 頁`
    });

    try {
      await synthesizeSlideNarration({
        slide,
        narrationDir,
        subtitleDir,
        provider
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`第 ${slide.slideNumber} 頁：${message}`);
    }

    workspace.project.narrationProvider = provider.id;
    await saveWorkspace(store, workspace);
  }

  reportProgress?.({
    stage: "旁白資產已更新",
    percent: 100,
    detail: failures.length > 0 ? `完成 ${slides.length - failures.length} 頁，失敗 ${failures.length} 頁` : `共完成 ${slides.length} 頁`
  });

  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
  }

  return workspace;
};

export const generateNarrationForSlide = async (input: {
  store: ProjectStore;
  projectId: string;
  slideId: string;
  provider?: TtsProviderAdapter;
  reportProgress?: ProgressReporter;
}) =>
  generateNarrationBatch({
    ...input,
    slideIds: [input.slideId]
  });

export const generateNarrationForAllSlides = async (input: {
  store: ProjectStore;
  projectId: string;
  provider?: TtsProviderAdapter;
  reportProgress?: ProgressReporter;
}) => {
  const workspace = hydrateLegacyWorkspace(await input.store.loadWorkspace(input.projectId));
  return generateNarrationBatch({
    ...input,
    slideIds: workspace.slides.map((slide) => slide.id)
  });
};

export const ensureSubtitleAssets = async (input: {
  store: ProjectStore;
  projectId: string;
  slideIds?: string[];
}) => {
  const { store, projectId, slideIds } = input;
  const workspace = hydrateLegacyWorkspace(await store.loadWorkspace(projectId));
  const projectDir = store.getProjectDir(projectId);
  const subtitleDir = path.join(projectDir, "audio", "subtitles");
  const targetSlides = workspace.slides.filter((slide) => !slideIds || slideIds.includes(slide.id));

  await ensureDir(subtitleDir);

  for (const slide of targetSlides) {
    if (slide.audioAsset.status !== "ready" || !slide.audioAsset.durationMs) {
      continue;
    }
    const transcript = slide.audioAsset.transcript || getNarrationText(slide);
    slide.subtitleAsset = await createSubtitleAssetFiles({
      slide,
      subtitleDir,
      transcript,
      durationMs: slide.audioAsset.durationMs
    });
  }

  await saveWorkspace(store, workspace);
  return workspace;
};

export const getAudioAssetStateLabel = (asset: AudioAsset) => {
  switch (asset.status) {
    case "ready":
      return "已生成";
    case "queued":
      return "進行中";
    case "failed":
      return "失敗";
    default:
      return "未生成";
  }
};
