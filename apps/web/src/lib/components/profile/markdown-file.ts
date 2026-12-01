/** The largest file "Import Markdown file" opens, in bytes: 256 KB, well past what a card holds. */
const MAX_FILE_BYTES = 256 * 1024;

/**
 * A picked file's text, read as UTF-8 by the browser (File.text()), or why it was not read. The dialog shows the text
 * for review before it replaces the card's; nothing here decides whether a card can hold it.
 */
export async function readMarkdownFile(file: File): Promise<{ text: string } | { refusal: string }> {
  if (file.size > MAX_FILE_BYTES) return { refusal: `${file.name} is over 256 KB. Pick a smaller file.` };
  try {
    return { text: await file.text() };
  } catch {
    return { refusal: `${file.name} could not be read. Pick it again, or another file.` };
  }
}
