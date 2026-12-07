// npx tsx scripts/test-chat-audio.ts
// Gera os arquivos com o próprio ffmpeg-static e converte de verdade.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "ffmpeg-static";
import { conversaoDeAudio, converterAudio } from "../lib/chat-audio";

const pasta = mkdtempSync(join(tmpdir(), "audio-"));
function gerar(nome: string, args: string[]): Buffer {
  const saida = join(pasta, nome);
  execFileSync(ffmpeg!, ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", ...args, "-y", saida]);
  return readFileSync(saida);
}
function info(b: Buffer): string {
  const f = join(pasta, "ver");
  writeFileSync(f, b);
  return String(spawnSync(ffmpeg!, ["-hide_banner", "-i", f]).stderr);
}

// Os dois formatos de gravação que a Meta não aceita.
const chrome = gerar("chrome.mp4", ["-c:a", "libopus", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "1000000", "-f", "mp4"]);
const webm = gerar("antigo.webm", ["-c:a", "libopus", "-f", "webm"]);

test("converte só o que precisa", () => {
  for (const b of [chrome, webm]) {
    assert.equal(conversaoDeAudio("whatsapp_meta", b), "ogg");
    assert.equal(conversaoDeAudio("whatsapp_avisa", b), "ogg");
    assert.equal(conversaoDeAudio("instagram", b), "m4a");
  }
  const m4a = gerar("celular.m4a", ["-c:a", "aac", "-f", "ipod"]);
  const mp3 = gerar("a.mp3", ["-c:a", "libmp3lame"]);
  const ogg = gerar("a.ogg", ["-c:a", "libopus"]);
  for (const b of [m4a, mp3, ogg]) assert.equal(conversaoDeAudio("whatsapp_meta", b), null);
  assert.equal(conversaoDeAudio("instagram", m4a), null);
  assert.equal(conversaoDeAudio("facebook", ogg), "m4a");
});

test("gravação vira OGG/Opus mono ou M4A/AAC, com duração", async () => {
  const ogg = await converterAudio(chrome, "ogg");
  assert.match(info(ogg), /Input #0, ogg[\s\S]*Duration: 00:00:03[\s\S]*Audio: opus, 48000 Hz, mono/);
  const m4a = await converterAudio(webm, "m4a");
  assert.match(info(m4a), /Duration: 00:00:03[\s\S]*Audio: aac/);
  assert.equal(m4a.includes("moof"), false);
});
