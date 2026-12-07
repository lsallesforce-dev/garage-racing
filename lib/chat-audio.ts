// Áudio do painel no formato que o canal entende. Só no servidor.
//
// O gravador do navegador não serve cru: o Chrome grava Opus dentro de MP4
// fragmentado (a Meta recusa: erro 131053), o Safari grava MP4 fragmentado e os
// antigos gravam WebM. WhatsApp recebe OGG/Opus mono (vira nota de voz);
// Instagram e Messenger recebem M4A/AAC. Arquivo comum anexado (mp3, m4a de
// celular, ogg no WhatsApp) passa intacto.

import { execFile } from "child_process";
import { promisify } from "util";
import { copyFile, chmod, readFile, writeFile, unlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import type { CanalEnvio } from "@/lib/chat-envio";

export type AlvoAudio = "ogg" | "m4a";

const ehMp4 = (b: Buffer) => b.subarray(4, 8).toString("latin1") === "ftyp";
const ehWebm = (b: Buffer) => b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3;
const ehOgg = (b: Buffer) => b.subarray(0, 4).toString("latin1") === "OggS";

/** Para qual formato converter, ou null se o arquivo já serve. */
export function conversaoDeAudio(canal: CanalEnvio, b: Buffer): AlvoAudio | null {
  const direto = canal === "instagram" || canal === "facebook";
  const gravacao = ehWebm(b) || (ehMp4(b) && (b.includes("moof") || !b.includes("mp4a")));
  if (gravacao || (direto && ehOgg(b))) return direto ? "m4a" : "ogg";
  return null;
}

async function binario(): Promise<string> {
  const mod = await import("ffmpeg-static");
  const origem = (mod.default ?? mod) as unknown as string;
  if (process.platform === "win32") return origem;
  // Na Vercel o pacote é só leitura: roda a partir de /tmp.
  const destino = join(tmpdir(), "ffmpeg_chat");
  try {
    await copyFile(origem, destino);
    await chmod(destino, 0o755);
  } catch (e: any) {
    if (e.code !== "ETXTBSY") throw e; // outra invocação está usando
  }
  return destino;
}

export async function converterAudio(entrada: Buffer, alvo: AlvoAudio): Promise<Buffer> {
  const id = randomUUID();
  const de = join(tmpdir(), `chat_audio_${id}`);
  const para = join(tmpdir(), `chat_audio_${id}.${alvo}`);
  const codec = alvo === "ogg"
    ? ["-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", "-application", "voip", "-f", "ogg"]
    : ["-c:a", "aac", "-b:a", "64k", "-ac", "1", "-movflags", "+faststart", "-f", "ipod"];
  try {
    await writeFile(de, entrada);
    await promisify(execFile)(await binario(), [
      "-hide_banner", "-loglevel", "error",
      "-protocol_whitelist", "file", "-i", de,
      "-vn", ...codec, "-y", para,
    ], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
    return await readFile(para);
  } finally {
    await Promise.allSettled([unlink(de), unlink(para)]);
  }
}
