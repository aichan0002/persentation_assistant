# Presentation Coach Assistant

Presentation Coach Assistant is a Windows-first, local-first Electron desktop app for reviewing finished presentation decks, editing speaking guidance page by page, and preparing later narration and export workflows.

This repository now includes Phase 2.

## What Phase 2 Adds

- Real PPTX and PDF import entry points
- Per-slide image generation stored inside each local project
- Per-slide text extraction
- Project explanation text upload
- Real slide records replacing the old mock slide list
- Replaceable slide analysis provider interface
- Mock local analysis provider for structured guidance generation
- Separate storage for analysis results and user edit overrides
- Re-analyze current slide without silently overwriting user edits
- Immediate total-duration updates when duration is edited

## Current Stack

- Desktop shell: Electron
- UI: React + TypeScript + Vite
- Storage:
  - Structured project state in local JSON for now
  - Imported assets stored in project folders
  - SQLite still planned for a later phase
- PPTX rendering:
  - Primary path: `pptx-glimpse`
  - Fallback path: local text-based PNG preview generation
- PDF rendering:
  - `pdf-to-png-converter`
- Text extraction:
  - PPTX: OOXML text run extraction from slide XML
  - PDF: `pdfjs-dist`

## Local Project Layout

Each project is stored under the Electron `userData/workspace/projects/<project-id>` directory:

```text
source/
slides/
  images/
  text/
audio/
exports/
notes/
analysis/
project.json
```

## Phase 2 Behavior

### PDF import

- Copies the original PDF into the local project
- Converts each page into a PNG image
- Extracts available text from each page
- Creates one slide record per page
- Runs the mock analysis provider for each slide

### PPTX import

- Copies the original PPTX into the local project
- Extracts slide text from OOXML slide XML
- Attempts to render each slide to PNG using `pptx-glimpse`
- Falls back to a generated text-preview PNG if full PPTX rendering fails on local fonts
- Creates one slide record per slide
- Runs the mock analysis provider for each slide

### Analysis and edits

- `analysisResult` stores provider output
- `userEdit` stores only manual overrides and optional duration override
- UI shows merged effective values
- Re-analysis updates `analysisResult` only
- Existing manual edits remain intact unless the user changes them

## Run Locally

### 1. Install dependencies

```powershell
& "C:/Program Files/nodejs/npm.cmd" install
```

### 2. Start development mode

```powershell
& "C:/Program Files/nodejs/npm.cmd" run dev
```

### 3. Build

```powershell
& "C:/Program Files/nodejs/npm.cmd" run build
```

## What Is Still Not Implemented

- Real cloud or local LLM analysis providers
- TTS generation
- Synced narration playback
- Script/audio/video export pipeline
- SQLite persistence
- Rich import progress reporting

## Next Phase

Phase 3 should focus on:

1. Real provider adapters for LLM analysis
2. Better prompt construction using slide image + extracted text + project explanation
3. Provider settings management
4. More resilient import diagnostics and progress states
