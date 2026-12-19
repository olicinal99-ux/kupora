import { parseHttpUrl } from "../urls";

/**
 * Lê o texto de uma atualização do Telegram.
 * Suporta mensagens de texto, legendas de fotos, vídeos, documentos, animações e áudios.
 * Também aproveita URLs escondidas em entidades (text_link) que não aparecem no texto visível.
 * O Kupora nunca baixa nem reenvia a mídia: só o texto é usado.
 */
export function buildMessageText(message: any): { text: string; hasMedia: boolean; mediaType: string | null } {
  const rawText =
    typeof message?.text === "string"
      ? message.text
      : typeof message?.caption === "string"
        ? message.caption
        : "";
  const entities = typeof message?.text === "string" ? message.entities : message?.caption_entities;
  const parts: string[] = [];
  const trimmed = rawText.trim();
  if (trimmed) parts.push(trimmed);

  if (Array.isArray(entities)) {
    for (const entity of entities) {
      if (!entity || typeof entity !== "object") continue;
      if (entity.type !== "text_link" && entity.type !== "url") continue;
      const rawUrl = typeof entity.url === "string" ? entity.url.trim() : "";
      if (!rawUrl) continue;
      const parsed = parseHttpUrl(rawUrl);
      if (!parsed) continue;
      const url = parsed.toString();
      if (rawText.includes(url) || parts.includes(url)) continue;
      parts.push(url);
    }
  }

  const mediaType = detectMediaType(message);
  return { text: parts.join("\n").trim(), hasMedia: mediaType !== null, mediaType };
}

export function detectMediaType(message: any): string | null {
  if (!message || typeof message !== "object") return null;
  if (Array.isArray(message.photo) && message.photo.length > 0) return "photo";
  if (message.video) return "video";
  if (message.video_note) return "video";
  if (message.document) return "document";
  if (message.animation) return "animation";
  if (message.audio) return "audio";
  if (message.voice) return "voice";
  return null;
}
