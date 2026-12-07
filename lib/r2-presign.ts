// URL assinada pra o navegador enviar arquivo direto ao R2 (mesma configuração
// de app/api/upload: o R2 não aceita o checksum que o AWS SDK injeta).

import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export async function urlDeUploadR2(key: string, contentType: string): Promise<string> {
  const r2 = new S3Client({
    region: "auto",
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  r2.middlewareStack.add(
    (next: any) => async (args: any) => {
      const headers = args?.request?.headers;
      for (const k of Object.keys(headers ?? {})) {
        const l = k.toLowerCase();
        if (l.startsWith("x-amz-checksum-") || l === "x-amz-sdk-checksum-algorithm") delete headers[k];
      }
      return next(args);
    },
    { step: "build", name: "stripR2ChecksumHeaders", priority: "low" },
  );
  return getSignedUrl(r2, new PutObjectCommand({ Bucket: "videos-estoque", Key: key, ContentType: contentType }), { expiresIn: 3600 });
}
