export type InlineRun = { kind: 'plain' | 'bold' | 'spec'; text: string };
export type ChatBlock = {
  kind: 'text' | 'heading' | 'list' | 'code' | 'quote' | 'table';
  text: string;
  runs?: InlineRun[];
  marker?: string;
  level?: number;
  rows?: InlineRun[][][];
};
/** Longer spellings of characters the panel font lacks. panel-font.ts draws the one-for-one ones. */
const SPELLED: Record<string, string> = {
  '…': '...', '•': '-', '½': '1/2', '¼': '1/4', '¾': '3/4', '²': '2', '³': '3', '±': '+/-', '≥': '>=', '≤': '<=',
  '→': '->', '←': '<-', '™': '', '®': '', '©': '',
};
export function headsetText(text: string): string {
  return text
    .replace(/[‘’′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/(\d)([½¼¾])/g, '$1 $2')
    .replace(/[…•½¼¾²³±≥≤→←™®©]/g, (c) => SPELLED[c])
    // Emoji and pictographs have no plain spelling: leave them out, with the space after them.
    .replace(/(?:[\p{Extended_Pictographic}\u2190-\u21ff\u2500-\u27bf][\u{1f3fb}-\u{1f3ff}\ufe0f\u200d]*)+ ?/gu, '');
}
export function inlineRuns(text: string): InlineRun[] {
  const clean = text
    .replace(/!?\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|\s)([*_])([^*_\n]+)\2(?=\W|$)/g, '$1$3');
  const runs: InlineRun[] = [];
  let at = 0;
  for (const m of clean.matchAll(/\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`/g)) {
    const i = m.index!;
    if (i > at) runs.push({ kind: 'plain', text: clean.slice(at, i) });
    runs.push({ kind: m[3] !== undefined ? 'spec' : 'bold', text: m[1] ?? m[2] ?? m[3] });
    at = i + m[0].length;
  }
  if (at < clean.length) runs.push({ kind: 'plain', text: clean.slice(at) });
  return runs;
}
function block(kind: ChatBlock['kind'], source: string, extra: Partial<ChatBlock> = {}): ChatBlock {
  const runs = inlineRuns(source);
  return {
    kind,
    text: runs.map((r) => r.text).join(''),
    ...(runs.some((r) => r.kind !== 'plain') ? { runs } : {}),
    ...extra,
  };
}
function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((s) => s.trim().replaceAll('\\|', '|'));
}
export function chatBlocks(reply: string): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let code: string[] | undefined,
    paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push(block('text', paragraph.join(' ')));
    paragraph = [];
  };
  const lines = headsetText(reply).replaceAll('\r\n', '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i],
      line = raw.trim();
    if (/^\x60{3}/.test(line)) {
      flush();
      if (code) {
        if (code.length) blocks.push({ kind: 'code', text: code.join('\n') });
        code = undefined;
      } else code = [];
      continue;
    }
    if (code) {
      code.push(raw);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line),
      item = /^(?:([-+*])|(\d+)[.)])\s+(.+)$/.exec(line);
    if (line.includes('|') && lines[i + 1]?.includes('|') && cells(lines[i + 1]).every((c) => /^:?-{3,}:?$/.test(c))) {
      const header = cells(line),
        rows = [header.map(inlineRuns)];
      flush();
      i++;
      while (lines[i + 1]?.includes('|') && cells(lines[i + 1]).length === header.length)
        rows.push(cells(lines[++i]).map(inlineRuns));
      blocks.push({
        kind: 'table',
        rows,
        text: rows.map((r) => r.map((c) => c.map((s) => s.text).join('')).join(' | ')).join('\n'),
      });
    } else if (heading) {
      flush();
      blocks.push(block('heading', heading[2], { level: heading[1].length }));
    } else if (item) {
      flush();
      const marker = item[2] ? item[2] + '.' : '-';
      const b = block('list', item[3], { marker });
      b.text = marker + ' ' + b.text;
      blocks.push(b);
    } else if (line.startsWith('>')) {
      flush();
      blocks.push(block('quote', line.replace(/^>\s*/, '')));
    } else if (line) paragraph.push(line);
    else flush();
  }
  flush();
  if (code?.length) blocks.push({ kind: 'code', text: code.join('\n') });
  return blocks;
}
export type ThinkingStep = { title: string; detail: string };
export function reasoningSteps(text: string): ThinkingStep[] {
  const chunks = headsetText(text)
    .replace(/(^|\n)\s*(?:#{1,6}\s+|\*\*(?=[^*]+\*\*))/g, '\n\n$&')
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (chunks.length > 24) chunks.splice(23, chunks.length - 23, chunks.slice(23).join('\n\n'));
  return chunks.map((chunk) => {
    const detail = inlineRuns(chunk.replace(/^#{1,6}\s+/, ''))
      .map((r) => r.text)
      .join('');
    const title = detail
      .split(/\n|[.!?](?:\s|$)/)[0]
      .trim()
      .split(/\s+/)
      .slice(0, 7)
      .join(' ');
    return { title: title || 'Reasoning', detail };
  });
}
