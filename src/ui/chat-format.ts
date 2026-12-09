export type ChatBlock = { kind: 'text' | 'heading' | 'list' | 'code'; text: string };

// The shipped headset font does not include common typographic punctuation.
export function headsetText(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-').replaceAll('…', '...').replaceAll('•', '-');
}

function inline(text: string): string {
  return text
    .replace(/!?\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/g, '$1')
    .replace(/(\*\*|__|~~)(\S.*?\S|\S)\1/g, '$2')
    .replace(/(^|\s)([*_])([^*_\n]+)\2(?=\W|$)/g, '$1$3')
    .replace(/`([^`]+)`/g, '$1');
}

/** Render common Markdown structure as UIKit text, without evaluating model output. */
export function chatBlocks(reply: string): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let code: string[] | undefined;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'text', text: inline(paragraph.join(' ')) });
    paragraph = [];
  };
  for (const raw of headsetText(reply).replaceAll('\r\n', '\n').split('\n')) {
    const line = raw.trim();
    if (/^```/.test(line)) {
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
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const item = /^(?:([-+*])|(\d+)[.)])\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', text: inline(heading[1]!) });
    } else if (item) {
      flush();
      blocks.push({ kind: 'list', text: (item[2] ? item[2] + '. ' : '- ') + inline(item[3]!) });
    } else if (line) paragraph.push(line);
    else flush();
  }
  flush();
  if (code?.length) blocks.push({ kind: 'code', text: code.join('\n') });
  return blocks;
}
