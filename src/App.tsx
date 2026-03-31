import { useEffect, useMemo, useRef, useState } from "react";
import {
  computeTotalDuration,
  getEffectiveDurationSeconds,
  getEffectiveSlideFields,
  getNarrationText,
  getSlideDisplayTitle,
  type AppProjectSummary,
  type AudioAssetStatus,
  type EditableSlideTextField,
  type ProjectWorkspaceState,
  type SlideRecord,
  type TaskProgress
} from "./shared/models";
import packageJson from "../package.json";

const textFields: Array<{ key: EditableSlideTextField; label: string; rows: number }> = [
  { key: "slideObjective", label: "頁面目標", rows: 3 },
  { key: "keyMessage", label: "核心訊息", rows: 3 },
  { key: "narrationDraft", label: "講稿草稿", rows: 7 },
  { key: "transitionNote", label: "轉場提示", rows: 3 },
  { key: "visualExplanationNote", label: "畫面說明", rows: 3 },
  { key: "possibleAudienceQuestion", label: "可能被問到", rows: 3 },
  { key: "notes", label: "備註", rows: 4 }
];

const analysisStatusLabels: Record<string, string> = { idle: "未分析", pending: "分析中", completed: "已完成", failed: "失敗" };
const audioStatusLabels: Record<AudioAssetStatus, string> = { not_generated: "未生成", queued: "進行中", ready: "已生成", failed: "失敗" };
const compact = (v: string) => v.replace(/\s+/g, " ").trim();
const formatDuration = (seconds: number) => `${Math.floor(Math.max(0, Math.round(seconds)) / 60)}:${String(Math.max(0, Math.round(seconds)) % 60).padStart(2, "0")}`;
const formatMilliseconds = (ms: number) => formatDuration(ms / 1000);
const toFileUrl = (filePath: string) => `file:///${filePath.replace(/\\/g, "/")}`;
const slideSummary = (slide: SlideRecord) => compact(getEffectiveSlideFields(slide).keyMessage || slide.analysisResult.summary || slide.sourceText).slice(0, 92);
const readySlidesOf = (slides: SlideRecord[]) => slides.filter((slide) => slide.audioAsset.status === "ready" && Boolean(slide.audioAsset.filePath));
const cueTextAt = (slide: SlideRecord | null, ms: number) => slide?.subtitleAsset.cues.find((cue) => ms >= cue.startMs && ms < cue.endMs)?.text ?? "";
const cloneWorkspace = (workspace: ProjectWorkspaceState): ProjectWorkspaceState => ({
  ...workspace,
  project: { ...workspace.project },
  exportJobs: workspace.exportJobs.map((job) => ({ ...job })),
  slides: workspace.slides.map((slide) => ({
    ...slide,
    analysisResult: { ...slide.analysisResult, structuredFields: { ...slide.analysisResult.structuredFields } },
    userEdit: { ...slide.userEdit, fieldOverrides: { ...slide.userEdit.fieldOverrides }, touchedFields: [...slide.userEdit.touchedFields] },
    audioAsset: { ...slide.audioAsset },
    subtitleAsset: { ...slide.subtitleAsset, cues: slide.subtitleAsset.cues.map((cue) => ({ ...cue })) }
  }))
});

export function App() {
  const [projects, setProjects] = useState<AppProjectSummary[]>([]);
  const [workspace, setWorkspace] = useState<ProjectWorkspaceState | null>(null);
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [paths, setPaths] = useState<{ appDataRoot: string; projectsRoot: string } | null>(null);
  const [newProjectName, setNewProjectName] = useState("新的簡報專案");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [taskProgress, setTaskProgress] = useState<TaskProgress>({ active: false, stage: "", percent: 0, detail: null });
  const [playbackStatus, setPlaybackStatus] = useState<"stopped" | "playing" | "paused">("stopped");
  const [playbackSlideId, setPlaybackSlideId] = useState<string | null>(null);
  const [playbackTimeMs, setPlaybackTimeMs] = useState(0);
  const [playbackDurationMs, setPlaybackDurationMs] = useState(0);
  const [activeSubtitle, setActiveSubtitle] = useState("");
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const selectedSlide = useMemo(() => workspace?.slides.find((slide) => slide.id === workspace.selectedSlideId) ?? null, [workspace]);
  const playbackSlide = useMemo(() => workspace?.slides.find((slide) => slide.id === playbackSlideId) ?? null, [workspace, playbackSlideId]);
  const slideFields = selectedSlide ? getEffectiveSlideFields(selectedSlide) : null;
  const readySlides = useMemo(() => readySlidesOf(workspace?.slides ?? []), [workspace]);
  const progressPercent = Math.max(0, Math.min(100, Math.round(taskProgress.percent)));

  const refreshProjects = async () => setProjects(await window.presentationCoachApi.listProjects());
  const setFreshWorkspace = async (nextWorkspace: ProjectWorkspaceState, message?: string) => {
    setWorkspace(nextWorkspace);
    if (message) setNotice(message);
    setError(null);
    await refreshProjects();
  };
  const persistWorkspace = async (nextWorkspace: ProjectWorkspaceState) => {
    const savedSummary = await window.presentationCoachApi.saveWorkspace(nextWorkspace);
    setProjects((current) => current.filter((project) => project.id !== savedSummary.id).concat(savedSummary).sort((l, r) => r.updatedAt.localeCompare(l.updatedAt)));
  };

  useEffect(() => {
    const init = async () => {
      try {
        const [nextProjects, nextPaths] = await Promise.all([window.presentationCoachApi.listProjects(), window.presentationCoachApi.getAppPaths()]);
        setProjects(nextProjects);
        setPaths(nextPaths);
      } catch (caughtError) {
        setError(caughtError instanceof Error ? caughtError.message : "初始化失敗。");
      } finally {
        setLoading(false);
      }
    };
    void init();
  }, []);

  useEffect(() => {
    const loadImages = async () => {
      if (!workspace?.slides.length) return setImageUrls({});
      const entries = await Promise.all(workspace.slides.map(async (slide) => [slide.id, slide.imagePath ? (await window.presentationCoachApi.readImageDataUrl(slide.imagePath)) ?? "" : ""] as const));
      setImageUrls(Object.fromEntries(entries));
    };
    void loadImages();
  }, [workspace]);

  useEffect(() => {
    if (!workspace?.project.id) return void setTaskProgress({ active: false, stage: "", percent: 0, detail: null });
    let cancelled = false;
    const sync = async () => {
      try {
        const next = await window.presentationCoachApi.getTaskProgress(workspace.project.id);
        if (!cancelled) setTaskProgress(next);
      } catch {
        if (!cancelled) setTaskProgress({ active: false, stage: "", percent: 0, detail: null });
      }
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 300);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [workspace?.project.id]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTime = () => { const ms = Math.round(audio.currentTime * 1000); setPlaybackTimeMs(ms); setActiveSubtitle(cueTextAt(playbackSlide, ms)); };
    const onMeta = () => setPlaybackDurationMs(Math.round(audio.duration * 1000));
    const onPlay = () => setPlaybackStatus("playing");
    const onPause = () => { if (audio.currentTime > 0 && !audio.ended) setPlaybackStatus("paused"); };
    const onEnded = async () => {
      const index = readySlides.findIndex((slide) => slide.id === playbackSlideId);
      const nextSlide = index >= 0 ? readySlides[index + 1] ?? null : null;
      if (!nextSlide?.audioAsset.filePath) { setPlaybackStatus("stopped"); setActiveSubtitle(""); return; }
      setWorkspace((current) => current ? { ...current, selectedSlideId: nextSlide.id } : current);
      setPlaybackSlideId(nextSlide.id);
      audio.src = toFileUrl(nextSlide.audioAsset.filePath);
      audio.currentTime = 0;
      setPlaybackTimeMs(0);
      setPlaybackDurationMs(nextSlide.audioAsset.durationMs ?? 0);
      await audio.play();
    };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onMeta);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", () => void onEnded());
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onMeta);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
    };
  }, [playbackSlide, playbackSlideId, readySlides]);

  const selectSlide = (slideId: string) => workspace && setWorkspace({ ...workspace, selectedSlideId: slideId });
  const navigateSlide = (target: "first" | "prev" | "next" | number) => {
    if (!workspace?.slides.length) return;
    const currentIndex = workspace.slides.findIndex((slide) => slide.id === workspace.selectedSlideId);
    const base = currentIndex >= 0 ? currentIndex : 0;
    const nextIndex = target === "first" ? 0 : target === "prev" ? Math.max(0, base - 1) : target === "next" ? Math.min(workspace.slides.length - 1, base + 1) : Math.min(workspace.slides.length - 1, Math.max(0, target - 1));
    selectSlide(workspace.slides[nextIndex].id);
  };
  const loadSlideAudio = async (slide: SlideRecord, autoplay: boolean) => {
    if (!audioRef.current || !slide.audioAsset.filePath) throw new Error("這一頁尚未生成旁白音檔。");
    audioRef.current.src = toFileUrl(slide.audioAsset.filePath);
    audioRef.current.currentTime = 0;
    setPlaybackSlideId(slide.id);
    setPlaybackTimeMs(0);
    setPlaybackDurationMs(slide.audioAsset.durationMs ?? 0);
    setActiveSubtitle("");
    workspace && setWorkspace({ ...workspace, selectedSlideId: slide.id });
    if (autoplay) await audioRef.current.play(); else audioRef.current.load();
  };

  const createProject = async () => {
    const name = newProjectName.trim();
    if (!name) throw new Error("請先輸入專案名稱。");
    setBusy("建立專案…");
    const summary = await window.presentationCoachApi.createProject(name);
    setNewProjectName("新的簡報專案");
    await refreshProjects();
    await setFreshWorkspace(await window.presentationCoachApi.openProject(summary.id));
    setBusy(null);
  };

  const runAction = async (action: () => Promise<void>) => { try { await action(); } catch (caughtError) { setError(caughtError instanceof Error ? caughtError.message : "操作失敗。"); } };

  const updateTextField = async (slideId: string, field: EditableSlideTextField, value: string) => {
    if (!workspace) return;
    const nextWorkspace = cloneWorkspace(workspace);
    const slide = nextWorkspace.slides.find((item) => item.id === slideId);
    if (!slide) return;
    if (value === slide.analysisResult.structuredFields[field]) { delete slide.userEdit.fieldOverrides[field]; slide.userEdit.touchedFields = slide.userEdit.touchedFields.filter((item) => item !== field); }
    else { slide.userEdit.fieldOverrides[field] = value; if (!slide.userEdit.touchedFields.includes(field)) slide.userEdit.touchedFields.push(field); }
    slide.userEdit.updatedAt = new Date().toISOString();
    nextWorkspace.project.totalDurationSeconds = computeTotalDuration(nextWorkspace.slides);
    setWorkspace(nextWorkspace);
    await persistWorkspace(nextWorkspace);
  };

  const updateDuration = async (slideId: string, nextValue: number) => {
    if (!workspace) return;
    const nextWorkspace = cloneWorkspace(workspace);
    const slide = nextWorkspace.slides.find((item) => item.id === slideId);
    if (!slide) return;
    slide.userEdit.durationSeconds = Number.isFinite(nextValue) ? Math.max(0, Math.round(nextValue)) : 0;
    slide.userEdit.updatedAt = new Date().toISOString();
    nextWorkspace.project.totalDurationSeconds = computeTotalDuration(nextWorkspace.slides);
    setWorkspace(nextWorkspace);
    await persistWorkspace(nextWorkspace);
  };

  return (
    <div className="app-shell">
      <audio ref={audioRef} preload="auto" />
      <header className="top-bar"><div><h1>Presentation Coach Assistant v{packageJson.version}</h1><p>匯入 PDF 或 PPTX，整理講稿、生成旁白、同步字幕，並輸出最終旁白影片。</p></div><div className="top-bar-meta"><div><span>專案資料夾</span><strong>{paths?.projectsRoot ?? "讀取中…"}</strong></div><div><span>總時長</span><strong>{workspace ? formatDuration(workspace.project.totalDurationSeconds) : "0:00"}</strong></div></div></header>
      {error ? <div className="status-banner error">{error}</div> : null}
      {notice ? <div className="status-banner info">{notice}</div> : null}
      {busy ? <div className="status-banner busy">{busy}</div> : null}
      {taskProgress.active ? <div className="status-banner progress"><div className="progress-header"><strong>{taskProgress.stage || "處理中"}</strong><span>{progressPercent}%</span></div>{taskProgress.detail ? <div className="progress-detail">{taskProgress.detail}</div> : null}<div className="progress-track"><div className="progress-bar" style={{ width: `${progressPercent}%` }} /></div></div> : null}
      <main className="content-grid">
        <section className="project-list-panel"><div className="panel-header"><h2>專案列表</h2><button onClick={() => void refreshProjects()}>重新整理</button></div><div className="new-project-card"><label><span>新專案名稱</span><input value={newProjectName} onChange={(event) => setNewProjectName(event.target.value)} /></label><button onClick={() => void runAction(createProject)}>建立專案</button></div>{loading ? <p className="empty-state">載入中…</p> : null}<div className="project-list">{projects.map((project) => <article key={project.id} className={`project-card ${workspace?.project.id === project.id ? "active" : ""}`}><button className="project-open-button" onClick={() => void runAction(async () => { setBusy("讀取專案…"); await setFreshWorkspace(await window.presentationCoachApi.openProject(project.id)); setBusy(null); })}><strong>{project.name}</strong><span>{project.sourceType ? project.sourceType.toUpperCase() : "尚未匯入來源檔"}</span><span>{project.slideCount} 頁</span><span>{formatDuration(project.totalDurationSeconds)}</span><span>{new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(project.updatedAt))}</span></button><div className="project-actions"><button onClick={() => void runAction(async () => { setBusy("讀取專案…"); await setFreshWorkspace(await window.presentationCoachApi.openProject(project.id)); setBusy(null); })}>開啟</button><button className="danger" onClick={() => void runAction(async () => { if (!window.confirm("確定要刪除這個專案嗎？")) return; setBusy("刪除專案…"); await window.presentationCoachApi.deleteProject(project.id); if (workspace?.project.id === project.id) setWorkspace(null); setBusy(null); await refreshProjects(); })}>刪除</button></div></article>)}</div></section>
        <section className="workspace-panel">
          {workspace ? (
            <>
              <div className="workspace-topbar"><div><h2>{workspace.project.name}</h2><p>{workspace.project.sourceFiles[0] ?? "尚未匯入 PPTX 或 PDF"}</p><p>{workspace.project.explanationTextPath ?? "尚未匯入補充說明文字檔"}</p></div><div className="workspace-actions"><button disabled={taskProgress.active} onClick={() => void runAction(async () => { const next = await window.presentationCoachApi.importSource(workspace.project.id); if (next) await setFreshWorkspace(next, "已重新匯入來源檔。"); })}>匯入 PPTX / PDF</button><button disabled={taskProgress.active} onClick={() => void runAction(async () => { setBusy("匯入補充說明…"); const next = await window.presentationCoachApi.importExplanation(workspace.project.id); if (next) await setFreshWorkspace(next, "已匯入補充說明。"); setBusy(null); })}>匯入補充說明</button><button disabled={!selectedSlide || taskProgress.active} onClick={() => void runAction(async () => { setBusy(`重新分析第 ${selectedSlide?.slideNumber} 頁…`); await setFreshWorkspace(await window.presentationCoachApi.reanalyzeSlide(workspace.project.id, selectedSlide!.id), `第 ${selectedSlide?.slideNumber} 頁已重新分析。`); setBusy(null); })}>重新分析目前頁面</button><button disabled={taskProgress.active} onClick={() => void runAction(async () => { setBusy("輸出除錯資料…"); const result = await window.presentationCoachApi.generateDebugBundle(workspace.project.id); setNotice(`除錯資料已輸出到 ${result.debugDir}`); setBusy(null); })}>匯出除錯資料</button></div></div>
              <div className="workspace-toolbar"><div className="nav-actions"><button onClick={() => navigateSlide("first")}>第一頁</button><button onClick={() => navigateSlide("prev")}>上一頁</button><button onClick={() => navigateSlide("next")}>下一頁</button><label className="jump-control"><span>跳到頁碼</span><input type="number" min={1} max={workspace.slides.length || 1} onKeyDown={(event) => event.key === "Enter" && navigateSlide(Number((event.target as HTMLInputElement).value))} /></label></div><div className="playback-actions"><button disabled={!selectedSlide} onClick={() => void runAction(async () => { if (selectedSlide) await loadSlideAudio(selectedSlide, true); })}>從目前頁播放</button><button disabled={playbackStatus !== "playing"} onClick={() => { audioRef.current?.pause(); setPlaybackStatus("paused"); }}>暫停</button><button disabled={playbackStatus === "stopped"} onClick={() => { if (audioRef.current) { audioRef.current.pause(); audioRef.current.currentTime = 0; } setPlaybackStatus("stopped"); setPlaybackTimeMs(0); setActiveSubtitle(""); }}>停止</button><button onClick={() => void runAction(async () => { const list = playbackStatus === "stopped" ? workspace.slides : readySlides; const currentId = playbackStatus === "stopped" ? workspace.selectedSlideId : playbackSlideId; const index = list.findIndex((slide) => slide.id === currentId); if (index > 0) playbackStatus === "stopped" ? selectSlide(list[index - 1].id) : await loadSlideAudio(list[index - 1], playbackStatus === "playing"); })}>播放上一頁</button><button onClick={() => void runAction(async () => { const list = playbackStatus === "stopped" ? workspace.slides : readySlides; const currentId = playbackStatus === "stopped" ? workspace.selectedSlideId : playbackSlideId; const index = list.findIndex((slide) => slide.id === currentId); if (index >= 0 && index < list.length - 1) playbackStatus === "stopped" ? selectSlide(list[index + 1].id) : await loadSlideAudio(list[index + 1], playbackStatus === "playing"); })}>播放下一頁</button></div><div className="toolbar-hint">{selectedSlide ? `目前選取第 ${selectedSlide.slideNumber} 頁，播放狀態：${playbackStatus === "playing" ? "播放中" : playbackStatus === "paused" ? "已暫停" : "已停止"}` : "請先選取一頁投影片"}</div></div>
              <div className="workspace-layout">
                <aside className="slides-panel"><div className="panel-header"><h3>投影片列表</h3><span>{workspace.slides.length} 頁｜旁白完成 {readySlides.length} 頁</span></div><div className="slides-list">{workspace.slides.map((slide) => <button key={slide.id} className={`slide-thumb ${workspace.selectedSlideId === slide.id ? "active" : ""}`} onClick={() => selectSlide(slide.id)}><div className="slide-thumb-image">{imageUrls[slide.id] ? <img src={imageUrls[slide.id]} alt={slide.title} /> : <span>第 {slide.slideNumber} 頁</span>}</div><div className="slide-thumb-body"><div className="slide-thumb-header"><span className="slide-thumb-number">P{slide.slideNumber}</span><span className="slide-thumb-duration">{formatDuration(getEffectiveDurationSeconds(slide))}</span></div><strong className="slide-thumb-title">{getSlideDisplayTitle(slide)}</strong><p className="slide-thumb-summary">{slideSummary(slide)}</p><div className="slide-thumb-footer"><span className={`slide-thumb-status is-${slide.analysisResult.status}`}>{analysisStatusLabels[slide.analysisResult.status]}</span><span className={`audio-status is-${slide.audioAsset.status}`}>旁白 {audioStatusLabels[slide.audioAsset.status]}</span></div></div></button>)}</div></aside>
                <section className="slide-preview-panel">{selectedSlide ? <><div className="panel-header"><h3>目前頁面</h3><span>第 {selectedSlide.slideNumber} 頁｜已手動編修 {selectedSlide.userEdit.touchedFields.length} 個欄位</span></div><div className="slide-preview"><div className="slide-canvas">{imageUrls[selectedSlide.id] ? <img className="slide-image" src={imageUrls[selectedSlide.id]} alt={selectedSlide.title} /> : <div className="mock-slide"><strong>{selectedSlide.title}</strong><p>這一頁尚未有可用的投影片預覽圖。</p></div>}</div><div className="slide-preview-meta"><div><span>分析狀態</span><strong>{analysisStatusLabels[selectedSlide.analysisResult.status]}</strong></div><div><span>旁白狀態</span><strong>{audioStatusLabels[selectedSlide.audioAsset.status]}</strong></div><div><span>實際音訊長度</span><strong>{selectedSlide.audioAsset.durationMs ? formatMilliseconds(selectedSlide.audioAsset.durationMs) : "尚未生成"}</strong></div></div><div className="playback-status-card"><div className="panel-header"><h3>同步播放</h3><span>{playbackSlide?.id === selectedSlide.id ? `${formatMilliseconds(playbackTimeMs)} / ${formatMilliseconds((playbackDurationMs || selectedSlide.audioAsset.durationMs) ?? 0)}` : "尚未播放這一頁"}</span></div><div className="subtitle-card"><span>即時字幕</span><p>{playbackSlide?.id === selectedSlide.id ? activeSubtitle || "播放時會依字幕時間軸顯示目前句子。" : selectedSlide.subtitleAsset.cues[0]?.text ?? "播放時會依字幕時間軸顯示目前句子。"}</p></div><div className="narration-card"><span>完整旁白稿</span><p>{selectedSlide.audioAsset.transcript || getNarrationText(selectedSlide)}</p></div></div><div className="readonly-card"><span>抽取文字</span><textarea rows={8} value={selectedSlide.sourceText} readOnly /></div><div className="readonly-card"><span>分析摘要</span><textarea rows={3} value={selectedSlide.analysisResult.summary} readOnly /></div></div></> : <p className="empty-state">請先選取一頁投影片。</p>}</section>
                <aside className="editor-panel">{selectedSlide && slideFields ? <><div className="panel-header"><h3>講稿與備註</h3><span>這裡編修的內容會覆蓋自動分析結果。</span></div><div className="editor-fields"><div className="action-cluster"><button disabled={taskProgress.active} onClick={() => void runAction(async () => await setFreshWorkspace(await window.presentationCoachApi.generateNarrationForSlide(workspace.project.id, selectedSlide.id), `第 ${selectedSlide.slideNumber} 頁旁白已更新。`))}>生成本頁旁白</button><button disabled={taskProgress.active || workspace.slides.length === 0} onClick={() => void runAction(async () => await setFreshWorkspace(await window.presentationCoachApi.generateNarrationForAllSlides(workspace.project.id), "全部旁白已更新。"))}>生成全部旁白</button></div><label className="field"><span>建議時長（秒）</span><input type="number" min={0} value={getEffectiveDurationSeconds(selectedSlide)} onChange={(event) => void runAction(async () => updateDuration(selectedSlide.id, Number(event.target.value)))} /></label>{textFields.map((field) => <label key={field.key} className={`field ${Object.prototype.hasOwnProperty.call(selectedSlide.userEdit.fieldOverrides, field.key) ? "edited" : ""}`}><span>{Object.prototype.hasOwnProperty.call(selectedSlide.userEdit.fieldOverrides, field.key) ? `${field.label}（已手動覆蓋）` : field.label}</span><textarea rows={field.rows} value={slideFields[field.key]} onChange={(event) => void runAction(async () => updateTextField(selectedSlide.id, field.key, event.target.value))} /></label>)}</div></> : <p className="empty-state">選取投影片後，這裡會顯示講稿編修欄位。</p>}</aside>
              </div>
              <footer className="bottom-bar"><div className="export-actions"><button disabled={taskProgress.active} onClick={() => void runAction(async () => await setFreshWorkspace((await window.presentationCoachApi.exportAudioFiles(workspace.project.id)).workspace, `音檔匯出完成。`))}>匯出逐頁音檔</button><button disabled={taskProgress.active} onClick={() => void runAction(async () => await setFreshWorkspace((await window.presentationCoachApi.exportScripts(workspace.project.id)).workspace, `講稿匯出完成。`))}>匯出逐頁與整份講稿</button><button disabled={taskProgress.active} onClick={() => void runAction(async () => await setFreshWorkspace((await window.presentationCoachApi.exportProjectPackage(workspace.project.id)).workspace, `專案封裝完成。`))}>匯出專案封裝</button><button disabled={taskProgress.active} onClick={() => void runAction(async () => await setFreshWorkspace((await window.presentationCoachApi.exportFinalVideo(workspace.project.id)).workspace, `最終影片匯出完成。`))}>匯出最終字幕旁白影片</button></div><div className="export-history">{workspace.exportJobs.slice(0, 3).map((job) => <div key={job.id} className={`export-job ${job.status}`}><strong>{job.kind}</strong><span>{job.status}</span><span>{job.outputPath ?? job.detail ?? "尚未完成"}</span></div>)}</div></footer>
            </>
          ) : <div className="workspace-empty"><h2>尚未選取專案</h2><p>先建立或開啟專案，再匯入 PPTX 或 PDF，接著就能產生講稿、旁白、字幕與最終影片。</p></div>}
        </section>
      </main>
    </div>
  );
}
