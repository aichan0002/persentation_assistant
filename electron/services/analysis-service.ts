import { promises as fs } from "node:fs";
import type { AnalyzeSlideInput, AnalysisResult, SlideStructuredFields } from "../../src/shared/models";

export interface SlideAnalysisProvider {
  id: string;
  analyzeSlide(input: AnalyzeSlideInput): Promise<AnalysisResult>;
}

const compactText = (value: string) => value.replace(/\s+/g, " ").trim();

const splitLines = (value: string) =>
  value
    .split(/\r?\n+/)
    .map((line) => compactText(line))
    .filter(Boolean);

const limitText = (value: string, maxLength: number) =>
  value.length <= maxLength ? value : `${value.slice(0, maxLength - 1).trimEnd()}…`;

const hasChinese = (value: string) => /[\u4e00-\u9fff]/u.test(value);

const isNoiseLine = (value: string) => {
  if (!value) {
    return true;
  }
  if (/^[\d\s:：/.,，。、+\-()%]+$/u.test(value)) {
    return true;
  }
  if (/^[A-Za-z]{1,3}$/u.test(value)) {
    return true;
  }
  return false;
};

const dedupeLines = (lines: string[]) => {
  const seen = new Set<string>();
  return lines.filter((line) => {
    const key = compactText(line);
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

const normalizeSentence = (value: string) => {
  const line = compactText(value).replace(/[;；,，、]+$/u, "");
  if (!line) {
    return "";
  }
  return /[。！？!?]$/u.test(line) ? line : `${line}。`;
};

const toSpokenTitle = (topic: string) => {
  const cleanTopic = compactText(topic);
  if (!cleanTopic) {
    return "";
  }

  const colonMatch = cleanTopic.match(/^(.+?)[：:](.+)$/u);
  if (colonMatch) {
    const [, left, right] = colonMatch;
    return normalizeSentence(`${left}的重點是${right}`);
  }

  if (cleanTopic.length <= 24) {
    return normalizeSentence(cleanTopic);
  }

  return normalizeSentence(limitText(cleanTopic, 36));
};

const collectContentLines = (lines: string[], topic: string) =>
  dedupeLines(lines)
    .filter((line) => compactText(line) !== compactText(topic))
    .filter((line) => !isNoiseLine(line))
    .filter((line) => line.length >= 4);

const pickKeyMessage = (topic: string, contentLines: string[], extracted: string) => {
  const directLine = contentLines.find((line) => line.length >= 10 && line.length <= 80);
  if (directLine) {
    return normalizeSentence(directLine);
  }

  if (topic) {
    return toSpokenTitle(topic);
  }

  return normalizeSentence(limitText(extracted, 70));
};

const buildNarrationDraft = (input: {
  topic: string;
  contentLines: string[];
  explanation: string;
}) => {
  const { topic, contentLines, explanation } = input;

  const sentences: string[] = [];
  const titleSentence = toSpokenTitle(topic);
  if (titleSentence) {
    sentences.push(titleSentence);
  }

  for (const line of contentLines) {
    const sentence = normalizeSentence(line);
    if (!sentence) {
      continue;
    }
    if (sentences.includes(sentence)) {
      continue;
    }
    sentences.push(sentence);
    if (sentences.length >= 4) {
      break;
    }
  }

  if (sentences.length < 3 && explanation) {
    sentences.push(normalizeSentence(`補充背景是${limitText(explanation, 90)}`));
  }

  return sentences.join(" ");
};

const buildSlideObjective = (topic: string, keyMessage: string) => {
  const objectiveSource = compactText(keyMessage).replace(/[。！？!?]$/u, "") || compactText(topic);
  return normalizeSentence(`把${limitText(objectiveSource, 48)}說清楚`);
};

const buildTransitionNote = (topic: string, contentLines: string[]) => {
  const nextHook = contentLines.find((line) => line.length >= 8) ?? topic;
  return normalizeSentence(`下一頁可以順著${limitText(nextHook, 40)}往下談，帶到比較、做法或後續影響`);
};

const buildVisualExplanationNote = (topic: string, contentLines: string[], hasImage: boolean) => {
  if (!hasImage) {
    return normalizeSentence("這頁沒有可用預覽圖時，先用標題與抽取文字交代重點");
  }

  const anchor = contentLines.find((line) => hasChinese(line)) ?? topic;
  return normalizeSentence(`先指出畫面中的主結構，再把${limitText(anchor, 36)}對應到這頁結論`);
};

const buildAudienceQuestion = (topic: string, keyMessage: string) => {
  const subject = compactText(keyMessage).replace(/[。！？!?]$/u, "") || compactText(topic);
  return normalizeSentence(`如果要落地${limitText(subject, 36)}，最先需要確認的前提是什麼`);
};

const buildNotes = (explanation: string, contentLines: string[]) => {
  if (explanation) {
    return normalizeSentence(`補充背景：${limitText(explanation, 160)}`);
  }

  const reminder = contentLines.find((line) => line.length >= 12);
  if (reminder) {
    return normalizeSentence(`可再補上${limitText(reminder, 48)}的背景、限制或決策依據`);
  }

  return normalizeSentence("可再補上背景脈絡、決策條件或前後頁的銜接");
};

class MockSlideAnalysisProvider implements SlideAnalysisProvider {
  readonly id = "mock-local-analysis";

  async analyzeSlide(input: AnalyzeSlideInput): Promise<AnalysisResult> {
    const explanation = compactText(input.optionalProjectExplanation ?? "");
    const extracted = compactText(input.extractedText);
    const lines = splitLines(input.extractedText);
    const topic = (lines[0] ?? compactText(input.slideTitle)) || `第 ${input.slideNumber} 頁`;
    const contentLines = collectContentLines(lines, topic);
    const keyMessage = pickKeyMessage(topic, contentLines, extracted || topic);
    const narrationDraft = buildNarrationDraft({
      topic,
      contentLines,
      explanation
    });
    const duration = Math.min(120, Math.max(20, Math.round((narrationDraft.length || extracted.length || 40) / 6)));

    const structuredFields: SlideStructuredFields = {
      slideObjective: buildSlideObjective(topic, keyMessage),
      keyMessage,
      narrationDraft,
      recommendedDurationSeconds: duration,
      transitionNote: buildTransitionNote(topic, contentLines),
      visualExplanationNote: buildVisualExplanationNote(topic, contentLines, Boolean(input.slideImagePath)),
      importantTerms: "",
      possibleAudienceQuestion: buildAudienceQuestion(topic, keyMessage),
      subtitleText: "",
      notes: buildNotes(explanation, contentLines)
    };

    return {
      provider: this.id,
      status: "completed",
      summary: extracted
        ? `已根據抽取文字整理重點，主要參考前 ${Math.min(lines.length, 6)} 行內容。`
        : "這頁尚未抽到足夠文字，建議依畫面內容補充講稿。",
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
