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

export type AudioAsset = {
  id: string;
  slideId: string;
  provider: string;
  status: "not_generated" | "queued" | "ready" | "failed";
  filePath: string | null;
  durationMs: number | null;
  createdAt: string | null;
};

export type ExportJob = {
  id: string;
  projectId: string;
  type: "script" | "audio" | "video" | "project";
  status: "idle" | "queued" | "running" | "completed" | "failed";
  outputPath: string | null;
  createdAt: string;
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
  slideObjective: title ? `Explain the purpose of "${title}" clearly.` : `Explain the purpose of slide ${slideNumber}.`,
  keyMessage: "Clarify the main point the audience should remember.",
  narrationDraft: "",
  recommendedDurationSeconds: 45,
  transitionNote: "Bridge naturally into the next slide.",
  visualExplanationNote: "Call out the chart, layout, or visual evidence on this slide.",
  importantTerms: "",
  possibleAudienceQuestion: "What follow-up question is most likely here?",
  subtitleText: "",
  notes: ""
});

export const createEmptyAnalysisResult = (slideNumber: number, title?: string): AnalysisResult => ({
  provider: "mock-local-analysis",
  status: "idle",
  summary: "No analysis has been generated yet.",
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
    analysisProvider: "mock-local-analysis"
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
}): SlideRecord => ({
  id: makeId(`slide${input.slideNumber}`),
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
  audioAsset: {
    id: makeId("audio"),
    slideId: "",
    provider: "mock-tts",
    status: "not_generated",
    filePath: null,
    durationMs: null,
    createdAt: null
  }
});

export const getEffectiveSlideFields = (slide: SlideRecord): SlideStructuredFields => ({
  ...slide.analysisResult.structuredFields,
  ...slide.userEdit.fieldOverrides,
  recommendedDurationSeconds:
    slide.userEdit.durationSeconds ?? slide.analysisResult.structuredFields.recommendedDurationSeconds
});

export const getEffectiveDurationSeconds = (slide: SlideRecord) =>
  slide.userEdit.durationSeconds ?? slide.analysisResult.structuredFields.recommendedDurationSeconds;

export const computeTotalDuration = (slides: SlideRecord[]) =>
  slides.reduce((acc, slide) => acc + getEffectiveDurationSeconds(slide), 0);

export const getSlideDisplayTitle = (slide: SlideRecord) =>
  slide.title.trim() || `Slide ${slide.slideNumber}`;
