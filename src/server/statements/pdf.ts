import 'server-only';

import { createHash } from 'node:crypto';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parseStatement, type Word } from './trade-republic.ts';

export async function readStatement(data: Uint8Array) {
  const fileHash = createHash('sha256').update(data).digest('hex');
  const task = getDocument({ data: new Uint8Array(data), verbosity: 0, stopAtErrors: true });
  try {
    const pdf = await task.promise;
    const pages: Word[][] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const words: Word[] = [];
      for (const item of content.items) {
        if ('str' in item && item.str.trim()) {
          words.push({
            x: item.transform[4],
            y: item.transform[5],
            text: item.str.trim().replace(/\s+/g, ' '),
          });
        }
      }
      pages.push(words);
      page.cleanup();
    }
    return { fileHash, ...parseStatement(pages) };
  } finally {
    await task.destroy();
  }
}
