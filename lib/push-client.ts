// Parte do navegador dos avisos: som, notificação e inscrição de Web Push.

export function suportaNotificacao(): boolean {
  return typeof window !== "undefined" && "Notification" in window && "serviceWorker" in navigator;
}

function chaveParaBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const cru = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(cru.length));
  for (let i = 0; i < cru.length; i++) bytes[i] = cru.charCodeAt(i);
  return bytes;
}

async function registroDoSw(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js");
  return navigator.serviceWorker.ready;
}

/** Inscreve este aparelho no push. false = sem push (não configurado/suportado). */
export async function inscreverPush(): Promise<boolean> {
  try {
    if (!suportaNotificacao() || Notification.permission !== "granted") return false;
    const reg = await registroDoSw();
    if (!reg.pushManager) return false;
    const res = await fetch("/api/chat/push");
    const { publicKey } = res.ok ? await res.json() : { publicKey: null };
    if (!publicKey) return false;
    const chave = chaveParaBytes(publicKey);
    let sub = await reg.pushManager.getSubscription();
    // Chave VAPID trocada: a inscrição antiga não serve mais.
    const antiga = sub?.options.applicationServerKey;
    if (sub && antiga && new Uint8Array(antiga).join() !== chave.join()) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chave });
    const salvo = await fetch("/api/chat/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sub.toJSON()),
    });
    return salvo.ok;
  } catch (e) {
    console.warn("⚠️ Push não ativado:", e);
    return false;
  }
}

/** Desliga o push deste aparelho (botão de avisos e logout). */
export async function desinscreverPush(): Promise<void> {
  try {
    if (!suportaNotificacao()) return;
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager?.getSubscription();
    if (!sub) return;
    await fetch("/api/chat/push", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
    await sub.unsubscribe();
  } catch (e) {
    console.warn("⚠️ Push não desligado:", e);
  }
}

/** Aviso do sistema com o painel aberto. Mesmo `tag` do push: um substitui o outro. */
export async function mostrarAviso(titulo: string, corpo: string, tag: string, url: string): Promise<void> {
  try {
    if (!suportaNotificacao() || Notification.permission !== "granted") return;
    const reg = await registroDoSw(); // Android não aceita new Notification()
    await reg.showNotification(titulo, { body: corpo, tag, icon: "/app/icon-192.png", data: { url }, silent: true });
  } catch (e) {
    console.warn("⚠️ Aviso não exibido:", e);
  }
}

let audio: AudioContext | null = null;

/** O navegador só libera som depois de um toque/clique na página. */
export function liberarSom(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
  } catch {
    // sem Web Audio: fica sem som
  }
}

export function tocarSom(): void {
  if (!audio || audio.state !== "running") return;
  const agora = audio.currentTime;
  [880, 1175].forEach((freq, i) => {
    const osc = audio!.createOscillator();
    const ganho = audio!.createGain();
    const inicio = agora + i * 0.13;
    osc.frequency.value = freq;
    ganho.gain.setValueAtTime(0.0001, inicio);
    ganho.gain.exponentialRampToValueAtTime(0.18, inicio + 0.02);
    ganho.gain.exponentialRampToValueAtTime(0.0001, inicio + 0.22);
    osc.connect(ganho).connect(audio!.destination);
    osc.start(inicio);
    osc.stop(inicio + 0.24);
  });
}
