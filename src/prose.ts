import type { ProseExcerpt } from './types.js';

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const HORIZONTAL_RULE_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const BULLET_START_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)(.+)$/;

/**
 * Deterministically parses free-text prose logs into verbatim excerpts with stable IDs (`prose_1`, ...).
 * Preserves section headings as `sectionContext` so relative dates in entries remain anchored
 * to their original shift header rather than drifting to `morningDate`.
 */
export function parseProseExcerpts(proseText: string): ProseExcerpt[] {
  const normalized = proseText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const excerpts: ProseExcerpt[] = [];
  let currentSection: string | null = null;
  let currentBuffer: string[] = [];
  let currentKind: 'paragraph' | 'bullet' | 'blockquote' | null = null;

  const flush = () => {
    if (currentBuffer.length === 0) return;
    const text = currentBuffer.join('\n').trim();
    currentBuffer = [];
    currentKind = null;
    if (!text) return;

    excerpts.push({
      id: `prose_${excerpts.length + 1}`,
      text,
      sectionContext: currentSection,
    });
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      flush();
      continue;
    }

    if (HORIZONTAL_RULE_RE.test(trimmed)) {
      flush();
      continue;
    }

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      flush();
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();
      // Keep the most specific heading (e.g. "## Night of Wed 27 May → morning Thu 28 May")
      // while avoiding overwriting a specific date heading with a generic top-level title if empty.
      if (level >= 2 || currentSection === null) {
        currentSection = headingText;
      }
      continue;
    }

    if (trimmed.startsWith('>')) {
      if (currentKind !== 'blockquote') {
        flush();
        currentKind = 'blockquote';
      }
      currentBuffer.push(rawLine);
      continue;
    }

    if (BULLET_START_RE.test(rawLine)) {
      // Each bullet point becomes its own verbatim excerpt for precise grounding refs.
      flush();
      currentKind = 'bullet';
      currentBuffer.push(rawLine.trim());
      continue;
    }

    if (currentKind === 'bullet' && /^\s+/.test(rawLine)) {
      // Continuation line of an indented bullet item
      currentBuffer.push(rawLine.trim());
      continue;
    }

    if (currentKind !== 'paragraph') {
      flush();
      currentKind = 'paragraph';
    }
    currentBuffer.push(rawLine);
  }

  flush();
  return excerpts;
}
