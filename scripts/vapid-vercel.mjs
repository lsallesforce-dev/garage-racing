// Gera o par de chaves VAPID e cadastra direto na Vercel (Production) SEM
// mostrar os valores nem gravar em arquivo. Ver docs/chat-push.md.
//
//   node scripts/vapid-vercel.mjs
//
// Pré-requisito: `npx vercel login` e `npx vercel link` já feitos nesta pasta.
import { spawnSync } from "node:child_process";
import webpush from "web-push";

const { publicKey, privateKey } = webpush.generateVAPIDKeys();

function cadastrar(nome, valor, extra = []) {
  // O valor vai pela entrada padrão: não aparece na tela nem no histórico.
  const r = spawnSync("npx", ["vercel", "env", "add", nome, "production", ...extra], {
    input: valor,
    stdio: ["pipe", "inherit", "inherit"],
    shell: true,
  });
  if (r.status !== 0) {
    console.error(`\nFalhou ao cadastrar ${nome}. Se ela já existe: npx vercel env rm ${nome} production`);
    process.exit(1);
  }
}

cadastrar("VAPID_PUBLIC_KEY", publicKey);
cadastrar("VAPID_PRIVATE_KEY", privateKey, ["--sensitive"]);
console.log("\nPronto. Faça um redeploy para as variáveis valerem.");
