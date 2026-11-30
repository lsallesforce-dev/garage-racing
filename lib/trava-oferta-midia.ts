// "Quer ver as fotos?" logo depois de mandar as fotos (Carmatti f782f58f e
// 2fadf6f2, 30/11). Não oferece o que já saiu neste turno ou já foi entregue
// DESTE carro; oferta do que ainda não foi continua.
import { partes, junta } from "@/lib/trava-afirmacoes";

const OFERTA = /\b(?:quer|queria|gostaria|posso|prefere|que tal|te mando|mando)\b[^.!?]{0,40}\b(?:fotos?|v[íi]deos?)\b[^.!?]*\?/i;
/** Parte específica ou fotos do carro do cliente: é outra oferta. */
const OUTRA = /\b(?:seu|sua|seus|suas|interior|interna|painel|motor|por dentro|detalh\w+|mais fotos|outras?|outro)\b/i;

export function travaOfertaMidia(p: { resposta: string; ja: { foto: boolean; video: boolean }; saiuAgora: boolean; citaOutroCarro: (f: string) => boolean }): string | null {
  if (!p.ja.foto && !p.ja.video) return null;
  let mudou = false;
  const ficam = partes(p.resposta).flatMap((pt) => {
    const { f } = pt;
    if (!OFERTA.test(f) || OUTRA.test(f) || p.citaOutroCarro(f)) return [pt];
    const foto = /\bfotos?\b/i.test(f), video = /\bv[íi]deos?\b/i.test(f);
    const semVideo = /n[ãa]o tem v[íi]deo|sem v[íi]deo/i.test(f);
    const sobraFoto = foto && !p.ja.foto, sobraVideo = video && !p.ja.video && !semVideo;
    if ((foto && sobraFoto && (!video || sobraVideo)) || (video && sobraVideo && (!foto || sobraFoto))) return [pt];
    mudou = true;
    if (sobraFoto) return [{ ...pt, f: "Quer ver as fotos?" }];
    if (sobraVideo) return [{ ...pt, f: "Quer ver um vídeo?" }];
    // "Esse não tem vídeo, mas quer ver as fotos?" e "... ou prefere agendar uma visita?": fica o resto.
    const prefere = f.match(/\bou\s+(prefere[^.!?]*\?)/i)?.[1];
    if (prefere) return [{ ...pt, f: prefere[0].toUpperCase() + prefere.slice(1) }];
    const antes = f.slice(0, f.match(OFERTA)!.index).replace(/[,;\s]+(?:mas|e|ent[ãa]o)?\s*$/i, "").trim();
    return antes.length >= 12 ? [{ ...pt, f: `${antes}.` }] : [];
  }).filter((x) => !(mudou && /^posso (?:te )?mandar[^.!?]*[.!]$/i.test(x.f)));
  if (!mudou) return null;
  return junta(ficam).trim() || (p.saiuAgora ? "Confere aí!" : "O que achou dele?");
}
