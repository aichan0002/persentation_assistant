# Development Plan

## Product Goal

建立一個單機、Windows 優先、桌面打包的 Presentation Coach Assistant，協助使用者在簡報完成後進行逐頁分析、講稿編修、語音生成、同步播放與最終字幕影片輸出。

## Delivery Phases

### Phase 1

- Electron + React + TypeScript 應用骨架
- 專案列表與本機專案管理
- 本機資料夾結構
- 匯入入口與 mock slide pipeline
- 三欄式編輯工作區
- 本地資料模型與 mock persistence

### Phase 2

- PPTX / PDF 真實匯入
- 頁面轉圖與縮圖產生
- 文字抽取與 slide asset manifest
- 匯入進度與錯誤處理
- SQLite 持久化初版

Status:
- Implemented import, image generation, extracted text, project explanation upload, replaceable analysis adapter boundary, and editable merged slide workspace
- Deferred SQLite and rich progress UI to later phases

### Phase 3

- Slide analysis pipeline
- LLM adapter interface
- 補充說明文字整合
- 分析結果回填到編輯欄位

### Phase 4

- TTS adapter interface
- 單頁 / 全簡報語音生成
- 音檔資產管理
- 播放同步與逐頁跳轉

### Phase 5

- 匯出逐頁 script / 全稿 / project bundle
- ffmpeg subtitle + voiceover video export
- export job queue 與狀態追蹤

## Engineering Rules

- 每一階段都必須保持可執行
- 先做 modular interfaces，再接真實 provider
- 重資源流程一律以 adapter 包裝
- 預設離線工作，只有分析、語音等可選重任務才允許上網
- UI 優先穩定可用，不追求過度視覺效果
