#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import path from "node:path";
import { config } from "dotenv";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, "../../..");
config({ path: path.join(repoRoot, ".env") });

const AWS_REGION = process.env.AWS_REGION || "us-east-1";
const AWS_ACCESS_KEY_ID = process.env.AWS_ACCESS_KEY_ID?.trim();
const AWS_SECRET_ACCESS_KEY = process.env.AWS_SECRET_ACCESS_KEY?.trim();
const SES_FROM_EMAIL = process.env.SES_FROM_EMAIL || "support@giveblackapp.com";
const SES_FROM_NAME = process.env.SES_FROM_NAME || "GiveBlack";
const toEmail = process.env.ADMIN_EMAIL || "support@giveblackapp.com";
const devCopyRaw = process.env.EMAIL_DEV_COPY || "";
const bccAddresses = devCopyRaw
  .split(",")
  .map((e) => e.trim())
  .filter(Boolean)
  .filter((e) => e.toLowerCase() !== toEmail.toLowerCase());

if (!AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) {
  console.error("AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be set in .env");
  process.exit(1);
}

const { emailLayout } = await import("../dist/services/email-template.js");

const content = `
  <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Test email</h2>
  <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">This is a test of the GiveBlack email design. All transactional emails (charity approve/reject, password reset, campaign goal reached, notifications) use this branding and contact footer.</p>
  <p style="color:#999999;font-size:14px;">Sent at ${new Date().toISOString()}</p>
`;

const html = emailLayout(content);

const from = SES_FROM_NAME ? `${SES_FROM_NAME} <${SES_FROM_EMAIL}>` : SES_FROM_EMAIL;
const client = new SESv2Client({
  region: AWS_REGION,
  credentials: { accessKeyId: AWS_ACCESS_KEY_ID, secretAccessKey: AWS_SECRET_ACCESS_KEY },
});

try {
  await client.send(
    new SendEmailCommand({
      FromEmailAddress: from,
      Destination: {
        ToAddresses: [toEmail],
        ...(bccAddresses.length ? { BccAddresses: bccAddresses } : {}),
      },
      Content: {
        Simple: {
          Subject: { Data: "GiveBlack: Test email (branding and contact)", Charset: "UTF-8" },
          Body: { Html: { Data: html, Charset: "UTF-8" } },
        },
      },
    })
  );
} catch (err) {
  console.error("SES send failed:", err instanceof Error ? err.message : err);
  process.exit(1);
}

console.log("Test email sent to:", toEmail);
if (bccAddresses.length) console.log("BCC (dev copy):", bccAddresses.join(", "));
