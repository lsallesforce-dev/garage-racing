/**
 * SERVICE WORKER do painel AutoZap — o mínimo pra o navegador oferecer
 * "Instalar app" (mesmo desenho do Tem Prêmio).
 *
 * Deliberadamente NÃO cacheia nada além dos ícones: painel, API, conversas e
 * estoque vão sempre direto pra rede. Lead e estoque velho na tela seria pior
 * que tela nenhuma — isto não é um app offline.
 */

const CACHE_NAME = "autozap-static-v1";
const STATIC_ASSETS = ["/app/icon-192.png", "/app/icon-512.png", "/app/apple-icon.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// Aviso de mensagem nova (lib/push-chat.ts). Todo push mostra notificação: o
// iPhone cancela a inscrição de quem recebe e não mostra nada.
self.addEventListener("push", (event) => {
  let dados = {};
  try {
    dados = event.data ? event.data.json() : {};
  } catch {
    // payload ilegível: cai no texto genérico
  }
  event.waitUntil(
    self.registration.showNotification(dados.titulo || "AutoZap", {
      body: dados.corpo || "nova mensagem",
      tag: dados.tag,
      icon: "/app/icon-192.png",
      data: { url: dados.url || "/chat" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/chat", self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const janelas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const painel = janelas.find((j) => new URL(j.url).pathname === "/chat") ?? janelas[0];
      if (painel) {
        try {
          const alvo = await painel.navigate(url.href);
          if (alvo) return alvo.focus();
        } catch {
          // aba não controlada por este SW: abre outra
        }
      }
      return self.clients.openWindow(url.href);
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !STATIC_ASSETS.includes(url.pathname)) return;
  event.respondWith(caches.match(event.request).then((cached) => cached ?? fetch(event.request)));
});
