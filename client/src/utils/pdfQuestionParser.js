import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

if (pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

/**
 * Reconstruct reading-order lines from a PDF ArrayBuffer using pdfjs-dist.
 */
export async function extractTextFromPdf(arrayBuffer) {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;
  const pageTexts = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const textContent = await page.getTextContent();

    // Group text items by Y coordinate (within 3px tolerance) to preserve lines
    const lineBuckets = [];
    for (const item of textContent.items) {
      if (!item || typeof item.str !== 'string') continue;
      const text = item.str;
      if (!text.trim()) continue;

      const x = item.transform ? item.transform[4] : 0;
      const y = item.transform ? item.transform[5] : 0;

      let bucket = lineBuckets.find((b) => Math.abs(b.y - y) <= 3);
      if (!bucket) {
        bucket = { y, items: [] };
        lineBuckets.push(bucket);
      }
      bucket.items.push({ x, str: text });
    }

    // Top-to-bottom (descending Y), left-to-right (ascending X)
    lineBuckets.sort((a, b) => b.y - a.y);
    const lines = lineBuckets.map((b) => {
      b.items.sort((a, c) => a.x - c.x);
      return b.items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
    });

    pageTexts.push(lines.join('\n'));
  }

  return pageTexts.join('\n');
}

function normalizeAnswerToken(raw, options) {
  if (!raw) return null;
  const val = raw.trim().toLowerCase();

  // Direct optionId
  if (/^opt_[1-5]$/.test(val)) return val;

  // Letter A-E (or a-e), possibly with trailing punctuation like "B)" or "B."
  const letterMatch = val.match(/^\(?([a-e])\)?[.)]?$/);
  if (letterMatch) {
    const idx = letterMatch[1].charCodeAt(0) - 'a'.charCodeAt(0) + 1;
    return `opt_${idx}`;
  }

  // Numeric 1-5
  const numMatch = val.match(/^([1-5])$/);
  if (numMatch) {
    return `opt_${numMatch[1]}`;
  }

  // True / False
  if (val === 'true' || val === 't') return 'opt_1';
  if (val === 'false' || val === 'f') return 'opt_2';

  // Match option text directly if user wrote full text after Answer:
  if (Array.isArray(options)) {
    const matched = options.find((o) => o.text.toLowerCase() === val);
    if (matched) return matched.optionId;
  }

  return null;
}

/**
 * Parse extracted PDF text into QUIX QBank JSON question objects.
 *
 * Supported pattern per question:
 *   1. Question text... (optional: [2 marks] or (2 marks))
 *   A) Option 1
 *   B) Option 2
 *   C) Option 3
 *   D) Option 4
 *   Answer: B
 *   Marks: 2
 */
export function parseQuestionsFromPdfText(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return { questions: [], warnings: ['PDF contained no readable text.'] };
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const blocks = [];
  let current = null;

  const questionStartRe = /^(?:Q(?:uestion)?\s*)?(\d+)[.)\]:]\s+(.+)$/i;
  const optionRe = /^\(?([A-Ea-e])[.)\]:]\s+(.+)$/;
  const answerRe = /^(?:Answer|Ans|Correct(?:\s+Answer|\s+Option)?|Key)\s*[:=-]\s*(.+)$/i;
  const marksRe = /^(?:Marks?|Points?|Score)\s*[:=-]\s*(\d+(?:\.\d+)?)$/i;

  const pushCurrent = () => {
    if (current) blocks.push(current);
  };

  for (const line of lines) {
    const qMatch = line.match(questionStartRe);
    if (qMatch) {
      pushCurrent();
      let qText = qMatch[2].trim();
      let inlineMarks = 1;
      const inlineMarksMatch = qText.match(/[\[(]\s*(\d+(?:\.\d+)?)\s*marks?\s*[\])]\s*$/i);
      if (inlineMarksMatch) {
        inlineMarks = Math.max(0.5, parseFloat(inlineMarksMatch[1]));
        qText = qText.slice(0, inlineMarksMatch.index).trim();
      }
      current = {
        num: qMatch[1],
        questionText: qText,
        options: [],
        rawAnswer: '',
        marks: inlineMarks,
      };
      continue;
    }

    if (!current) continue;

    const ansMatch = line.match(answerRe);
    if (ansMatch) {
      current.rawAnswer = ansMatch[1].trim();
      continue;
    }

    const mMatch = line.match(marksRe);
    if (mMatch) {
      const parsed = parseFloat(mMatch[1]);
      if (!Number.isNaN(parsed) && parsed >= 0.5) {
        current.marks = parsed;
      }
      continue;
    }

    const optMatch = line.match(optionRe);
    if (optMatch) {
      const letter = optMatch[1].toUpperCase();
      const idx = letter.charCodeAt(0) - 'A'.charCodeAt(0) + 1;
      current.options.push({
        optionId: `opt_${idx}`,
        text: optMatch[2].trim(),
      });
      continue;
    }

    // Continuation line for question text (if options haven't started yet)
    if (current.options.length === 0 && !current.rawAnswer) {
      current.questionText = `${current.questionText} ${line}`.trim();
    }
  }
  pushCurrent();

  const questions = [];
  const warnings = [];

  for (const block of blocks) {
    const ansLower = block.rawAnswer.toLowerCase();
    const looksTrueFalse =
      (block.options.length === 0 && (ansLower === 'true' || ansLower === 'false' || ansLower === 't' || ansLower === 'f')) ||
      (block.options.length === 2 &&
        block.options[0].text.toLowerCase() === 'true' &&
        block.options[1].text.toLowerCase() === 'false');

    if (looksTrueFalse) {
      const tfOptions = [
        { optionId: 'opt_1', text: 'True' },
        { optionId: 'opt_2', text: 'False' },
      ];
      const correctOptionId = normalizeAnswerToken(block.rawAnswer, tfOptions) || 'opt_1';
      questions.push({
        questionText: block.questionText,
        questionType: 'true-false',
        options: tfOptions,
        correctOptionId,
        marks: block.marks,
      });
      continue;
    }

    if (block.options.length < 2) {
      warnings.push(`Question ${block.num}: skipped (found fewer than 2 options).`);
      continue;
    }

    const correctOptionId = normalizeAnswerToken(block.rawAnswer, block.options);
    if (!correctOptionId || !block.options.some((o) => o.optionId === correctOptionId)) {
      warnings.push(`Question ${block.num}: skipped (missing or invalid Answer line "${block.rawAnswer || 'none'}").`);
      continue;
    }

    questions.push({
      questionText: block.questionText,
      questionType: 'multiple-choice',
      options: block.options,
      correctOptionId,
      marks: block.marks,
    });
  }

  return { questions, warnings };
}
