import { getGeminiClient, isGeminiConfigured } from './geminiClient.ts';

export function chunkTextForEmbedding(text: string, maxChars = 1500): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  const chunks: string[] = [];
  let offset = 0;
  while (offset < cleaned.length && chunks.length < 24) {
    chunks.push(cleaned.slice(offset, offset + maxChars));
    offset += maxChars - 150;
  }
  return chunks;
}

export async function generateEmbeddingVector(text: string): Promise<number[] | null> {
  if (!isGeminiConfigured() || !text.trim()) {
    return null;
  }
  const ai = getGeminiClient();
  const result = await ai.models.embedContent({
    model: 'gemini-embedding-2',
    contents: [text.slice(0, 6000)],
  });
  const values = result.embeddings?.[0]?.values;
  return Array.isArray(values) ? values : null;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}
