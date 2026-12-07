// Só o que o painel usa (lib/push-chat.ts) — evita mais uma dependência de tipos.
declare module "web-push" {
  interface PushSubscription {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }
  interface Options {
    vapidDetails?: { subject: string; publicKey: string; privateKey: string };
    TTL?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
    timeout?: number;
  }
  const webpush: {
    sendNotification(sub: PushSubscription, payload?: string, options?: Options): Promise<{ statusCode: number }>;
    generateVAPIDKeys(): { publicKey: string; privateKey: string };
  };
  export default webpush;
}
