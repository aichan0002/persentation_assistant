import { promises as fs } from "node:fs";
import type { AnalyzeSlideInput, AnalysisResult, SlideStructuredFields } from "../../src/shared/models";

export interface SlideAnalysisProvider {
  id: string;
  analyzeSlide(input: AnalyzeSlideInput): Promise<AnalysisResult>;
}

const compactText = (value: string) => value.replace(/\s+/g, " ").trim();

const splitText = (value: string) =>
  value
    .split(/\r?\n+/)
    .map((line) => compactText(line))
    .filter(Boolean);

const limitText = (value: string, maxLength: number) =>
  value.length <= maxLength ? value : `${value.slice(0, maxLength - 1).trimEnd()}…`;

class MockSlideAnalysisProvider implements SlideAnalysisProvider {
  readonly id = "mock-local-analysis";

  async analyzeSlide(input: AnalyzeSlideInput): Promise<AnalysisResult> {
    const explanation = compactText(input.optionalProjectExplanation ?? "");
    const extracted = compactText(input.extractedText);
    const lines = splitText(input.extractedText);
    const primaryLine = lines[0] ?? input.slideTitle;
    const secondaryLine = lines[1] ?? "";
    const topic = primaryLine || `第 ${input.slideNumber} 頁`;
    const duration = Math.min(120, Math.max(20, Math.round((extracted.length || 40) / 5)));

    const imageHint = input.slideImagePath
      ? `請搭配第 ${input.slideNumber} 頁的畫面內容說明重點。`
      : "";

    const structuredFields: SlideStructuredFields = {
      slideObjective: `協助聽眾理解「${limitText(topic, 80)}」的核心意思。`,
      keyMessage: secondaryLine || limitText(extracted || topic, 120),
      narrationDraft: [
        `這一頁請聚焦說明 ${topic}。`,
        secondaryLine ? `補充重點是：${secondaryLine}。` : "",
        explanation ? `可參考補充說明中的脈絡：${limitText(explanation, 120)}。` : "",
        imageHint
      ]
        .filter(Boolean)
        .join(" "),
      recommendedDurationSeconds: duration,
      transitionNote: `收尾時把第 ${input.slideNumber} 頁的重點順勢帶到下一段。`,
      visualExplanationNote: imageHint || "請說明這一頁的圖表、版面或視覺證據與主題的關聯。",
      importantTerms: lines.slice(0, 3).join(" | "),
      possibleAudienceQuestion: `聽眾可能會追問「${topic}」的背景、限制或實際影響是什麼？`,
      subtitleText: limitText(extracted || topic, 90),
      notes: explanation ? `補充說明摘要：${limitText(explanation, 180)}` : "目前沒有額外補充說明，可由你手動補充脈絡。"
    };

    return {
      provider: this.id,
      status: "completed",
      summary: extracted
        ? `已根據抽取文字建立基礎分析，前幾行重點共參考 ${Math.min(lines.length, 6)} 行內容。`
        : "這一頁沒有抽到明確文字，分析結果主要依賴頁面標題與通用講解結構。",
      structuredFields,
      createdAt: new Date().toISOString(),
      errorMessage: null
    };
  }
}

export const defaultAnalysisProvider: SlideAnalysisProvider = new MockSlideAnalysisProvider();

export const readProjectExplanation = async (explanationTextPath: string | null) => {
  if (!explanationTextPath) {
    return null;
  }
  try {
    const content = await fs.readFile(explanationTextPath, "utf-8");
    return content.trim() || null;
  } catch {
    return null;
  }
};
