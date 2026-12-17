import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { openJson, sealJson } from "../src/vault";

const KEY_A = randomBytes(32).toString("base64url");
const KEY_B = randomBytes(32).toString("base64url");

describe("cofre AES-256-GCM", () => {
  test("cifra e decifra o mesmo objeto", () => {
    const secret = { appSecret: "segredo-super-secreto", token: "mlk_exemplo" };
    const blob = sealJson(secret, KEY_A);
    expect(blob).not.toContain("segredo-super-secreto");
    expect(openJson<typeof secret>(blob, KEY_A)).toEqual(secret);
  });

  test("duas cifragens do mesmo objeto geram textos diferentes", () => {
    const a = sealJson({ x: 1 }, KEY_A);
    const b = sealJson({ x: 1 }, KEY_A);
    expect(a).not.toBe(b);
  });

  test("chave errada falha", () => {
    const blob = sealJson({ x: 1 }, KEY_A);
    expect(() => openJson(blob, KEY_B)).toThrow();
  });

  test("conteúdo adulterado falha", () => {
    const blob = sealJson({ x: 1 }, KEY_A);
    const parts = blob.split(".");
    const tampered = [parts[0], parts[1], parts[2].slice(0, -2) + (parts[2].endsWith("AA") ? "BB" : "AA")].join(".");
    expect(() => openJson(tampered, KEY_A)).toThrow();
  });
});
