import { useEffect, useMemo, useState } from "react";
import {
  computeTotalDuration,
  getEffectiveDurationSeconds,
  getEffectiveSlideFields,
  getSlideDisplayTitle,
  type AppProjectSummary,
  type EditableSlideTextField,
  type ProjectWorkspaceState,
  type TaskProgress
} from "./shared/models";
import packageJson from "../package.json";

const textFields: Array<{
  key: EditableSlideTextField;
  label: string;
  multiline?: boolean;
  rows?: number;
}> = [
  { key: "slideObjective", label: "頁面目標" },
  { key: "keyMessage", label: "關鍵訊息", multiline: true, rows: 3 },
  { key: "narrationDraft", label: "講稿草稿", multiline: true, rows: 6 },
  { key: "transitionNote", label: "轉場提示", multiline: true, rows: 3 },
  { key: "visualExplanationNote", label: "視覺說明", multiline: true, rows: 3 },
  { key: "importantTerms", label: "重要詞彙 / 數字", multiline: true, rows: 3 },
  { key: "possibleAudienceQuestion", label: "可能的聽眾問題", multiline: true, rows: 3 },
  { key: "subtitleText", label: "字幕文字", multiline: true, rows: 3 },
  { key: "notes", label: "自由備註", multiline: true, rows: 4 }
];

const analysisStatusLabels: Record<string, string> = {
  idle: "尚未分析",
  pending: "分析中",
  completed: "已完成",
  failed: "失敗"
};

const formatDuration = (seconds: number) => {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const remain = safeSeconds % 60;
  return `${minutes}:${String(remain).padStart(2, "0")}`;
};

const formatDate = (value: string) =>
  new Intl.DateTimeFormat("zh-TW", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));

const cloneWorkspace = (workspace: ProjectWorkspaceState): ProjectWorkspaceState => ({
  ...workspace,
  project: { ...workspace.project },
  slides: workspace.slides.map((slide) => ({
    ...slide,
    analysisResult: {
      ...slide.analysisResult,
      structuredFields: { ...slide.analysisResult.structuredFields }
    },
    userEdit: {
      ...slide.userEdit,
      fieldOverrides: { ...slide.userEdit.fieldOverrides },
      touchedFields: [...slide.userEdit.touchedFields]
    },
    audioAsset: { ...slide.audioAsset }
  }))
});

export function App() {
  const [projects, setProjects] = useState<AppProjectSummary[]>([]);
  const [workspace, setWorkspace] = useState<ProjectWorkspaceState | null>(null);
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [paths, setPaths] = useState<{ appDataRoot: string; projectsRoot: string } | null>(null);
  const [newProjectName, setNewProjectName] = useState("新專案");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [taskProgress, setTaskProgress] = useState<TaskProgress>({
    active: false,
    stage: "",
    percent: 0,
    detail: null
  });

  const selectedSlide = useMemo(() => {
    if (!workspace?.selectedSlideId) {
      return null;
    }
    return workspace.slides.find((slide) => slide.id === workspace.selectedSlideId) ?? null;
  }, [workspace]);

  const refreshProjects = async () => {
    const nextProjects = await window.presentationCoachApi.listProjects();
    setProjects(nextProjects);
  };

  useEffect(() => {
    const initialize = async () => {
      try {
        setLoading(true);
        const [nextProjects, nextPaths] = await Promise.all([
          window.presentationCoachApi.listProjects(),
          window.presentationCoachApi.getAppPaths()
        ]);
        setProjects(nextProjects);
        setPaths(nextPaths);
      } catch (caughtError) {
        setError(caughtError instanceof Error ? caughtError.message : "初始化應用程式時發生錯誤。");
      } finally {
        setLoading(false);
      }
    };

    void initialize();
  }, []);

  useEffect(() => {
    const loadImages = async () => {
      if (!workspace?.slides.length) {
        setImageUrls({});
        return;
      }

      const imageEntries = await Promise.all(
        workspace.slides.map(async (slide) => {
          if (!slide.imagePath) {
            return [slide.id, ""] as const;
          }
          const dataUrl = await window.presentationCoachApi.readImageDataUrl(slide.imagePath);
          return [slide.id, dataUrl ?? ""] as const;
        })
      );

      setImageUrls(Object.fromEntries(imageEntries));
    };

    void loadImages();
  }, [workspace]);

  useEffect(() => {
    if (!workspace?.project.id) {
      setTaskProgress({
        active: false,
        stage: "",
        percent: 0,
        detail: null
      });
      return;
    }

    let cancelled = false;

    const syncProgress = async () => {
      try {
        const nextProgress = await window.presentationCoachApi.getTaskProgress(workspace.project.id);
        if (!cancelled) {
          setTaskProgress(nextProgress);
        }
      } catch {
        if (!cancelled) {
          setTaskProgress({
            active: false,
            stage: "",
            percent: 0,
            detail: null
          });
        }
      }
    };

    void syncProgress();
    const timer = window.setInterval(() => {
      void syncProgress();
    }, 300);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [workspace?.project.id]);

  const openProject = async (projectId: string) => {
    try {
      setBusy("正在開啟專案...");
      const nextWorkspace = await window.presentationCoachApi.openProject(projectId);
      setWorkspace(nextWorkspace);
      setError(null);
      await refreshProjects();
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "開啟專案失敗。");
    } finally {
      setBusy(null);
    }
  };

  const createProject = async () => {
    const name = newProjectName.trim();
    if (!name) {
      setError("請先輸入專案名稱。");
      return;
    }

    try {
      setBusy("正在建立專案...");
      const summary = await window.presentationCoachApi.createProject(name);
      setNewProjectName(`${name} 副本`);
      setError(null);
      await refreshProjects();
      await openProject(summary.id);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "建立專案失敗。");
      setBusy(null);
    }
  };

  const deleteProject = async (projectId: string) => {
    if (!window.confirm("確定要刪除此本機專案嗎？這會移除專案資料夾與匯入資產。")) {
      return;
    }

    try {
      setBusy("正在刪除專案...");
      await window.presentationCoachApi.deleteProject(projectId);
      if (workspace?.project.id === projectId) {
        setWorkspace(null);
      }
      setError(null);
      await refreshProjects();
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "刪除專案失敗。");
    } finally {
      setBusy(null);
    }
  };

  const persistWorkspace = async (nextWorkspace: ProjectWorkspaceState) => {
    const savedSummary = await window.presentationCoachApi.saveWorkspace(nextWorkspace);
    setProjects((current) =>
      current
        .filter((project) => project.id !== savedSummary.id)
        .concat(savedSummary)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    );
  };

  const updateTextField = async (slideId: string, field: EditableSlideTextField, value: string) => {
    if (!workspace) {
      return;
    }

    const nextWorkspace = cloneWorkspace(workspace);
    const slide = nextWorkspace.slides.find((item) => item.id === slideId);
    if (!slide) {
      return;
    }

    const analysisValue = slide.analysisResult.structuredFields[field];
    if (value === analysisValue) {
      delete slide.userEdit.fieldOverrides[field];
      slide.userEdit.touchedFields = slide.userEdit.touchedFields.filter((item) => item !== field);
    } else {
      slide.userEdit.fieldOverrides[field] = value;
      if (!slide.userEdit.touchedFields.includes(field)) {
        slide.userEdit.touchedFields.push(field);
      }
    }

    slide.userEdit.updatedAt = new Date().toISOString();
    nextWorkspace.project.totalDurationSeconds = computeTotalDuration(nextWorkspace.slides);
    setWorkspace(nextWorkspace);

    try {
      await persistWorkspace(nextWorkspace);
      setError(null);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "儲存欄位變更失敗。");
    }
  };

  const updateDuration = async (slideId: string, nextValue: number) => {
    if (!workspace) {
      return;
    }

    const nextWorkspace = cloneWorkspace(workspace);
    const slide = nextWorkspace.slides.find((item) => item.id === slideId);
    if (!slide) {
      return;
    }

    slide.userEdit.durationSeconds = Number.isFinite(nextValue) ? Math.max(0, Math.round(nextValue)) : 0;
    slide.userEdit.updatedAt = new Date().toISOString();
    nextWorkspace.project.totalDurationSeconds = computeTotalDuration(nextWorkspace.slides);
    setWorkspace(nextWorkspace);

    try {
      await persistWorkspace(nextWorkspace);
      setError(null);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "儲存頁面時長失敗。");
    }
  };

  const importSource = async () => {
    if (!workspace) {
      return;
    }

    try {
      setError(null);
      const nextWorkspace = await window.presentationCoachApi.importSource(workspace.project.id);
      if (nextWorkspace) {
        setWorkspace(nextWorkspace);
        await refreshProjects();
      }
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "匯入簡報檔案失敗。");
    }
  };

  const importExplanation = async () => {
    if (!workspace) {
      return;
    }

    try {
      setBusy("正在匯入補充說明文字...");
      const nextWorkspace = await window.presentationCoachApi.importExplanation(workspace.project.id);
      if (nextWorkspace) {
        setWorkspace(nextWorkspace);
        setError(null);
        await refreshProjects();
      }
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "匯入補充說明文字失敗。");
    } finally {
      setBusy(null);
    }
  };

  const runReanalysis = async () => {
    if (!workspace || !selectedSlide) {
      return;
    }

    try {
      setBusy(`正在重新分析第 ${selectedSlide.slideNumber} 頁...`);
      const nextWorkspace = await window.presentationCoachApi.reanalyzeSlide(workspace.project.id, selectedSlide.id);
      setWorkspace(nextWorkspace);
      setError(null);
      await refreshProjects();
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "重新分析失敗。");
    } finally {
      setBusy(null);
    }
  };

  const generateDebugBundle = async () => {
    if (!workspace) {
      return;
    }

    try {
      setBusy("正在產生除錯資料...");
      const result = await window.presentationCoachApi.generateDebugBundle(workspace.project.id);
      setError(`除錯資料已產生：${result.debugDir}`);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "產生除錯資料失敗。");
    } finally {
      setBusy(null);
    }
  };

  const navigateSlide = (target: "first" | "prev" | "next" | number) => {
    if (!workspace || workspace.slides.length === 0) {
      return;
    }

    const currentIndex = workspace.slides.findIndex((slide) => slide.id === workspace.selectedSlideId);
    let nextIndex = currentIndex < 0 ? 0 : currentIndex;

    if (target === "first") {
      nextIndex = 0;
    } else if (target === "prev") {
      nextIndex = Math.max(0, nextIndex - 1);
    } else if (target === "next") {
      nextIndex = Math.min(workspace.slides.length - 1, nextIndex + 1);
    } else {
      nextIndex = Math.min(workspace.slides.length - 1, Math.max(0, target - 1));
    }

    setWorkspace({ ...workspace, selectedSlideId: workspace.slides[nextIndex]?.id ?? null });
    setError(null);
  };

  const slideFields = selectedSlide ? getEffectiveSlideFields(selectedSlide) : null;
  const editedFieldCount = selectedSlide?.userEdit.touchedFields.length ?? 0;
  const progressPercent = Math.max(0, Math.min(100, Math.round(taskProgress.percent)));

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div>
          <h1>Presentation Coach Assistant v{packageJson.version}</h1>
          <p>本機優先的簡報分析與講稿編修工具，目前已支援 PDF 與 PPTX 匯入、逐頁分析與手動編輯保存。</p>
        </div>
        <div className="top-bar-meta">
          <div>
            <span>專案根目錄</span>
            <strong>{paths?.projectsRoot ?? "讀取中..."}</strong>
          </div>
          <div>
            <span>總時長</span>
            <strong>{workspace ? formatDuration(workspace.project.totalDurationSeconds) : "0:00"}</strong>
          </div>
        </div>
      </header>

      {error ? (
        <div className="status-banner error" onClick={() => setError(null)}>
          {error}
        </div>
      ) : null}

      {busy ? <div className="status-banner busy">{busy}</div> : null}

      {taskProgress.active ? (
        <div className="status-banner progress">
          <div className="progress-header">
            <strong>{taskProgress.stage || "處理中"}</strong>
            <span>{progressPercent}%</span>
          </div>
          {taskProgress.detail ? <div className="progress-detail">{taskProgress.detail}</div> : null}
          <div className="progress-track" aria-hidden="true">
            <div className="progress-bar" style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      ) : null}

      <main className="content-grid">
        <section className="project-list-panel">
          <div className="panel-header">
            <h2>本機專案</h2>
            <button onClick={() => void refreshProjects()}>重新整理</button>
          </div>

          <div className="new-project-card">
            <label>
              <span>建立新專案</span>
              <input value={newProjectName} onChange={(event) => setNewProjectName(event.target.value)} />
            </label>
            <button onClick={() => void createProject()}>建立並開啟</button>
          </div>

          {loading ? <p className="empty-state">載入中...</p> : null}

          <div className="project-list">
            {projects.map((project) => (
              <article key={project.id} className={`project-card ${workspace?.project.id === project.id ? "active" : ""}`}>
                <button className="project-open-button" onClick={() => void openProject(project.id)}>
                  <strong>{project.name}</strong>
                  <span>{project.sourceType ? project.sourceType.toUpperCase() : "尚未匯入來源檔"}</span>
                  <span>{project.slideCount} 頁</span>
                  <span>{formatDuration(project.totalDurationSeconds)}</span>
                  <span>{formatDate(project.updatedAt)}</span>
                </button>
                <div className="project-actions">
                  <button onClick={() => void openProject(project.id)}>開啟</button>
                  <button className="danger" onClick={() => void deleteProject(project.id)}>
                    刪除
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="workspace-panel">
          {workspace ? (
            <>
              <div className="workspace-topbar">
                <div>
                  <h2>{workspace.project.name}</h2>
                  <p>{workspace.project.sourceFiles[0] ?? "尚未匯入 PPTX 或 PDF"}</p>
                  <p>{workspace.project.explanationTextPath ?? "尚未上傳補充說明文字。"}</p>
                </div>
                <div className="workspace-actions">
                  <button disabled={taskProgress.active} onClick={() => void importSource()}>
                    匯入 PPTX / PDF
                  </button>
                  <button disabled={taskProgress.active} onClick={() => void importExplanation()}>
                    上傳補充說明
                  </button>
                  <button disabled={!selectedSlide || taskProgress.active} onClick={() => void runReanalysis()}>
                    重新分析目前頁面
                  </button>
                  <button disabled={taskProgress.active} onClick={() => void generateDebugBundle()}>
                    匯出除錯資料
                  </button>
                </div>
              </div>

              <div className="workspace-layout">
                <aside className="slides-panel">
                  <div className="panel-header">
                    <h3>投影片列表</h3>
                    <span>{workspace.slides.length}</span>
                  </div>
                  <div className="slides-list">
                    {workspace.slides.map((slide) => {
                      const imageUrl = imageUrls[slide.id];
                      return (
                        <button
                          key={slide.id}
                          className={`slide-thumb ${workspace.selectedSlideId === slide.id ? "active" : ""}`}
                          onClick={() => {
                            setWorkspace({ ...workspace, selectedSlideId: slide.id });
                            setError(null);
                          }}
                        >
                          <div className="slide-thumb-image">
                            {imageUrl ? <img src={imageUrl} alt={slide.title} /> : <span>第 {slide.slideNumber} 頁</span>}
                          </div>
                          <div className="slide-thumb-meta">
                            <strong>{getSlideDisplayTitle(slide)}</strong>
                            <span>{formatDuration(getEffectiveDurationSeconds(slide))}</span>
                            <span>{analysisStatusLabels[slide.analysisResult.status] ?? slide.analysisResult.status}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </aside>

                <section className="slide-preview-panel">
                  {selectedSlide ? (
                    <>
                      <div className="panel-header">
                        <h3>目前頁面</h3>
                        <span>
                          第 {selectedSlide.slideNumber} 頁．已編輯 {editedFieldCount} 個欄位
                        </span>
                      </div>
                      <div className="slide-preview">
                        <div className="slide-canvas">
                          {imageUrls[selectedSlide.id] ? (
                            <img className="slide-image" src={imageUrls[selectedSlide.id]} alt={selectedSlide.title} />
                          ) : (
                            <div className="mock-slide">
                              <strong>{selectedSlide.title}</strong>
                              <p>尚未產生投影片預覽圖。</p>
                            </div>
                          )}
                        </div>
                        <div className="slide-preview-meta">
                          <div>
                            <span>分析提供者</span>
                            <strong>{selectedSlide.analysisResult.provider}</strong>
                          </div>
                          <div>
                            <span>分析狀態</span>
                            <strong>{analysisStatusLabels[selectedSlide.analysisResult.status] ?? selectedSlide.analysisResult.status}</strong>
                          </div>
                          <div>
                            <span>建議時長</span>
                            <strong>{selectedSlide.analysisResult.structuredFields.recommendedDurationSeconds} 秒</strong>
                          </div>
                        </div>
                        <div className="readonly-card">
                          <span>抽取文字</span>
                          <textarea rows={8} value={selectedSlide.sourceText} readOnly />
                        </div>
                        <div className="readonly-card">
                          <span>分析摘要</span>
                          <textarea rows={3} value={selectedSlide.analysisResult.summary} readOnly />
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="empty-state">請先在左側選擇一頁投影片。</p>
                  )}
                </section>

                <aside className="editor-panel">
                  {selectedSlide && slideFields ? (
                    <>
                      <div className="panel-header">
                        <h3>結構化欄位</h3>
                        <span>使用者編輯會覆蓋分析結果</span>
                      </div>
                      <div className="editor-fields">
                        <label className="field">
                          <span>頁面時長（秒）</span>
                          <input
                            type="number"
                            min={0}
                            value={getEffectiveDurationSeconds(selectedSlide)}
                            onChange={(event) => void updateDuration(selectedSlide.id, Number(event.target.value))}
                          />
                        </label>
                        {textFields.map((field) => {
                          const isEdited = Object.prototype.hasOwnProperty.call(selectedSlide.userEdit.fieldOverrides, field.key);
                          const fieldValue = slideFields[field.key];
                          return (
                            <label key={field.key} className={`field ${isEdited ? "edited" : ""}`}>
                              <span>{isEdited ? `${field.label}（已編輯）` : field.label}</span>
                              {field.multiline ? (
                                <textarea
                                  rows={field.rows ?? 3}
                                  value={fieldValue}
                                  onChange={(event) => void updateTextField(selectedSlide.id, field.key, event.target.value)}
                                />
                              ) : (
                                <input
                                  value={fieldValue}
                                  onChange={(event) => void updateTextField(selectedSlide.id, field.key, event.target.value)}
                                />
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <p className="empty-state">匯入檔案後，這裡會顯示每頁的可編輯講稿欄位。</p>
                  )}
                </aside>
              </div>

              <footer className="bottom-bar">
                <div className="nav-actions">
                  <button onClick={() => navigateSlide("first")}>第一頁</button>
                  <button onClick={() => navigateSlide("prev")}>上一頁</button>
                  <button onClick={() => navigateSlide("next")}>下一頁</button>
                  <label className="jump-control">
                    <span>跳至頁碼</span>
                    <input
                      type="number"
                      min={1}
                      max={workspace.slides.length || 1}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          navigateSlide(Number((event.target as HTMLInputElement).value));
                        }
                      }}
                    />
                  </label>
                </div>
                <div className="export-actions">
                  <button disabled>影片匯出（Phase 4）</button>
                  <button disabled>TTS 產生（Phase 4）</button>
                </div>
              </footer>
            </>
          ) : (
            <div className="workspace-empty">
              <h2>尚未開啟專案</h2>
              <p>請先建立本機專案並匯入 PPTX 或 PDF。Phase 2 已完成真實匯入、抽字、頁面預覽與逐頁編輯保存。</p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
