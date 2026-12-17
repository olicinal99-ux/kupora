import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { masterKey } from "./config";

function keyBytes(key?: string): Buffer {
  const raw = key ?? masterKey();
  const bytes = Buffer.from(raw, "base64url");
  if (bytes.length !== 32) {
    throw new Error("KUPORA_MASTER_KEY inválida: esperado 32 bytes em base64url");
  }
  return bytes;
}

/** Cifra um objeto JSON com AES-256-GCM. Formato: iv.tag.ciphertext (base64url). */
export function sealJson(value: unknown, key?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), iv);
  const plain = Buffer.from(JSON.stringify(value), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
}

/** Decifra e valida o blob. Lança erro se a chave estiver errada ou o conteúdo tiver sido alterado. */
export function openJson<T>(blob: string, key?: string): T {
  if (!blob) return {} as T;
  const parts = blob.split(".");
  if (parts.length !== 3) throw new Error("Segredo armazenado em formato inválido");
  const [ivRaw, tagRaw, dataRaw] = parts;
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(key), Buffer.from(ivRaw, "base64url"));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  const plain = Buffer.concat([decipher.update(Buffer.from(dataRaw, "base64url")), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as T;
}
