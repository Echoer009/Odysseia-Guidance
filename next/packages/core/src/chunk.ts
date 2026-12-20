/** 知识库统一分块：800 字一块，块间重叠 100 字（沿用旧论坛向量库参数）。 */
export const CHUNK_SIZE = 800;
export const CHUNK_OVERLAP = 100;

const BREAK_CHARS = "\n。！？!?；;";

export function splitChunks(text: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + CHUNK_SIZE, text.length);
    if (end < text.length) {
      // 优先在句末/换行处断开，避免把一句话切成两半。
      const floor = start + Math.floor(CHUNK_SIZE * 0.6);
      for (let index = end - 1; index >= floor; index -= 1) {
        if (BREAK_CHARS.includes(text[index]!)) {
          end = index + 1;
          break;
        }
      }
    }
    const chunk = text.slice(start, end).trim();
    if (chunk.length > 0) chunks.push(chunk);
    if (end >= text.length) break;
    start = Math.max(end - CHUNK_OVERLAP, start + 1);
  }
  return chunks;
}
