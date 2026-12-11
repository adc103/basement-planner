export const MAX_FILES = 3;
export const MAX_TEXT_BYTES = 24 * 1024;
export const MAX_PDF_BYTES = 2 * 1024 * 1024;
export type AIFileAttachment = { name: string; size: number } & ({ kind: 'text'; text: string; truncated: boolean } | { kind: 'pdf'; blob: Blob });

export function attachmentKind(file: Pick<File,'name'|'type'>): 'image'|'text'|'pdf'|undefined {
  if (file.type.startsWith('image/')) return 'image';
  if (/\.pdf$/i.test(file.name)) return 'pdf';
  if (/\.(txt|md|json|csv)$/i.test(file.name)) return 'text';
}
export async function readAttachment(file: File): Promise<AIFileAttachment> {
  const kind = attachmentKind(file);
  const name = file.name.slice(0, 160), size = file.size;
  if (kind === 'pdf') {
    if (size > MAX_PDF_BYTES) throw new Error('PDFs must be 2 MB or smaller.');
    if (await file.slice(0,5).text() !== '%PDF-') throw new Error('Invalid PDF file.');
    return { kind, name, size, blob: file };
  }
  if (kind !== 'text') throw new Error('Unsupported attachment type.');
  const truncated = size > MAX_TEXT_BYTES;
  const text = (await file.slice(0, MAX_TEXT_BYTES).text()).replace(/\uFFFD$/, truncated ? '' : '\uFFFD');
  return { kind, name, size, text, truncated };
}
