export type SourceType = "pptx" | "pdf" | null;

export type SlideStructuredFields = {
  slideObjective: string;
  keyMessage: string;
  narrationDraft: string;
  recommendedDurationSeconds: number;
  transitionNote: string;
  visualExplanationNote: string;
  importantTerms: string;
  possibleAudienceQuestion: string;
  subtitleText: string;
  notes: string;
};

export type EditableSlideTextField = Exclude<keyof SlideStructuredFields, "recommendedDurationSeconds">;

export type AnalysisStatus = "idle" | "pending" | "completed" | "failed";

export type AnalysisResult = {
  provider: string;
  status: AnalysisStatus;
  summary: string;
  structuredFields: SlideStructuredFields;
  createdAt: string | null;
  errorMessage: string | null;
};

export type UserEdit = {
  fieldOverrides: Partial<Record<EditableSlideTextField, string>>;
  durationSeconds: number | null;
  touchedFields: EditableSlideTextField[];
  updatedAt: string | null;
};

export type AudioAssetStatus = "not_generated" | "queued" | "ready" | "failed";

export type AudioAsset = {
  id: string;
  slideId: string;
  provider: string;
  voiceName: string | null;
  status: AudioAssetStatus;
  filePath: string | null;
  durationMs: number | null;
  transcript: string;
  createdAt: string | null;
  errorMessage: string | null;
};

export type SubtitleCue = {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
};

export type SubtitleAsset = {
  id: string;
  slideId: string;
  source: "generated" | "manual";
  status: AudioAssetStatus;
  filePath: string | null;
  srtPath: string | null;
  vttPath: string | null;
  cues: SubtitleCue[];
  createdAt: string | null;
  errorMessage: string | null;
};

export type ExportJobKind = "audio-files" | "scripts" | "video" | "project-package";
export type ExportJobStatus = "idle" | "queued" | "running" | "completed" | "failed";

export type ExportJob = {
  id: string;
  projectId: string;
  kind: ExportJobKind;
  status: ExportJobStatus;
  outputPath: string | null;
  createdAt: string;
  detail: string | null;
  errorMessage: string | null;
};

export type SlideRecord = {
  id: string;
  projectId: string;
  slideNumber: number;
  title: string;
  sourceText: string;
  sourceTextPath: string | null;
  imagePath: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  analysisResult: AnalysisResult;
  userEdit: UserEdit;
  audioAsset: AudioAsset;
  subtitleAsset: SubtitleAsset;
};

export type ProjectRecord = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  sourceType: SourceType;
  sourceFiles: string[];
  explanationTextPath: string | null;
  totalDurationSeconds: number;
  analysisProvider: string;
  narrationProvider: string | null;
};

export type AppProjectSummary = {
  id: string;
  name: string;
  updatedAt: string;
  slideCount: number;
  totalDurationSeconds: number;
  sourceType: SourceType;
  projectPath: string;
};

export type ProjectWorkspaceState = {
  project: ProjectRecord;
  slides: SlideRecord[];
  selectedSlideId: string | null;
  exportJobs: ExportJob[];
};

export type TaskProgress = {
  active: boolean;
  stage: string;
  percent: number;
  detail: string | null;
};

export type AnalyzeSlideInput = {
  slideNumber: number;
  slideTitle: string;
  slideImagePath: string | null;
  extractedText: string;
  optionalProjectExplanation: string | null;
};

const nowIso = () => new Date().toISOString();
const makeId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;

export const createDefaultStructuredFields = (slideNumber: number, title?: string): SlideStructuredFields => ({
  slideObjective: title ? `說清楚「${title}」這頁想傳達的目的。` : `說清楚第 ${slideNumber} 頁的目的。`,
  keyMessage: "整理這頁最需要觀眾記住的一句話。",
  narrationDraft: "",
  recommendedDurationSeconds: 45,
  transitionNote: "自然銜接到下一頁的比較、做法或結論。",
  visualExplanationNote: "指出畫面中的主要結構，再連回這頁結論。",
  importantTerms: "",
  possibleAudienceQuestion: "想像聽眾在這一頁最可能追問什麼。",
  subtitleText: "",
  notes: ""
});

export const createEmptyAnalysisResult = (slideNumber: number, title?: string): AnalysisResult => ({
  provider: "mock-local-analysis",
  status: "idle",
  summary: "尚未產生分析。",
  structuredFields: createDefaultStructuredFields(slideNumber, title),
  createdAt: null,
  errorMessage: null
});

export const createEmptyUserEdit = (): UserEdit => ({
  fieldOverrides: {},
  durationSeconds: null,
  touchedFields: [],
  updatedAt: null
});

export const createEmptyAudioAsset = (slideId: string): AudioAsset => ({
  id: makeId("audio"),
  slideId,
  provider: "windows-sapi-zh-tw",
  voiceName: null,
  status: "not_generated",
  filePath: null,
  durationMs: null,
  transcript: "",
  createdAt: null,
  errorMessage: null
});

export const createEmptySubtitleAsset = (slideId: string): SubtitleAsset => ({
  id: makeId("subtitle"),
  slideId,
  source: "generated",
  status: "not_generated",
  filePath: null,
  srtPath: null,
  vttPath: null,
  cues: [],
  createdAt: null,
  errorMessage: null
});

export const createExportJob = (projectId: string, kind: ExportJobKind): ExportJob => ({
  id: makeId("export"),
  projectId,
  kind,
  status: "queued",
  outputPath: null,
  createdAt: nowIso(),
  detail: null,
  errorMessage: null
});

export const createProjectDraft = (name: string): ProjectRecord => {
  const timestamp = nowIso();
  return {
    id: makeId("project"),
    name,
    createdAt: timestamp,
    updatedAt: timestamp,
    sourceType: null,
    sourceFiles: [],
    explanationTextPath: null,
    totalDurationSeconds: 0,
    analysisProvider: "mock-local-analysis",
    narrationProvider: null
  };
};

export const createImportedSlideRecord = (input: {
  projectId: string;
  slideNumber: number;
  title: string;
  sourceText: string;
  sourceTextPath: string | null;
  imagePath: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
}): SlideRecord => {
  const slideId = makeId(`slide${input.slideNumber}`);
  return {
    id: slideId,
    projectId: input.projectId,
    slideNumber: input.slideNumber,
    title: input.title,
    sourceText: input.sourceText,
    sourceTextPath: input.sourceTextPath,
    imagePath: input.imagePath,
    imageWidth: input.imageWidth,
    imageHeight: input.imageHeight,
    analysisResult: createEmptyAnalysisResult(input.slideNumber, input.title),
    userEdit: createEmptyUserEdit(),
    audioAsset: createEmptyAudioAsset(slideId),
    subtitleAsset: createEmptySubtitleAsset(slideId)
  };
};

export const getEffectiveSlideFields = (slide: SlideRecord): SlideStructuredFields => ({
  ...slide.analysisResult.structuredFields,
  ...slide.userEdit.fieldOverrides,
  recommendedDurationSeconds:
    slide.userEdit.durationSeconds ?? slide.analysisResult.structuredFields.recommendedDurationSeconds
});

export const getEffectiveDurationSeconds = (slide: SlideRecord) =>
  slide.userEdit.durationSeconds ?? slide.analysisResult.structuredFields.recommendedDurationSeconds;

export const getNarrationText = (slide: SlideRecord) => {
  const fields = getEffectiveSlideFields(slide);
  const narration = fields.narrationDraft.trim();
  if (narration) {
    return narration;
  }

  const keyMessage = fields.keyMessage.trim();
  if (keyMessage) {
    return keyMessage;
  }

  return slide.sourceText.trim() || getSlideDisplayTitle(slide);
};

export const computeTotalDuration = (slides: SlideRecord[]) =>
  slides.reduce((acc, slide) => acc + getEffectiveDurationSeconds(slide), 0);

export const getSlideDisplayTitle = (slide: SlideRecord) =>
  slide.title.trim() || `Slide ${slide.slideNumber}`;
