import { extractUrls } from "../urls";
import { convertLink, type ConvertOptions } from "./converter";
import type { ConversionOutcome } from "../types";

export interface LinkOccurrence {
  raw: string;
  start: number;
  end: number;
}

export interface ExtractedMessageLink {
  /** Primeiro texto encontrado para este endereço. */
  raw: string;
  /** URL normalizada; é o mesmo endereço que é convertido uma única vez. */
  originalUrl: string;
  occurrences: LinkOccurrence[];
}

export interface MessageLinkResult {
  link: ExtractedMessageLink;
  outcome: ConversionOutcome | null;
  failure: string | null;
}

export type ConvertFn = (url: string, options: ConvertOptions) => Promise<ConversionOutcome>;

/**
 * Separa os links da mensagem e agrupa repetições do mesmo endereço.
 * Cada endereço é convertido uma única vez; todas as ocorrências são substituídas no texto.
 */
export function groupMessageLinks(text: string): ExtractedMessageLink[] {
  const map = new Map<string, ExtractedMessageLink>();
  for (const found of extractUrls(text)) {
    let item = map.get(found.normalized);
    if (!item) {
      item = { raw: found.raw, originalUrl: found.normalized, occurrences: [] };
      map.set(found.normalized, item);
    }
    item.occurrences.push({ raw: found.raw, start: found.start, end: found.end });
  }
  return [...map.values()];
}

/** Processa cada link individualmente; uma falha não interrompe os outros links. */
export async function processMessageLinks(
  text: string,
  options: ConvertOptions,
  convert: ConvertFn = convertLink,
): Promise<MessageLinkResult[]> {
  const links = groupMessageLinks(text);
  const results: MessageLinkResult[] = [];
  for (const link of links) {
    try {
      const outcome = await convert(link.originalUrl, options);
      results.push({ link, outcome, failure: null });
    } catch {
      results.push({ link, outcome: null, failure: "Não consegui converter esse link agora. Tente novamente daqui a pouco." });
    }
  }
  return results;
}
