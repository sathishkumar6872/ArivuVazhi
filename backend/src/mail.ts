import nodemailer from "nodemailer";
import { config } from "./config.js";

let transport: nodemailer.Transporter | null = null;

/** True when SMTP is set up (SMTP_HOST, SMTP_USER, SMTP_PASS). */
export function mailConfigured() {
  return Boolean(config.mail.host && config.mail.user && config.mail.pass && config.mail.from);
}

/** Sends one plain-text email. Throws when email is not set up or the server refuses it. */
export async function sendMail(input: { to: string; subject: string; text: string }) {
  if (!mailConfigured()) throw new Error("Email is not configured");
  transport ??= nodemailer.createTransport({
    host: config.mail.host,
    port: config.mail.port,
    secure: config.mail.port === 465,
    auth: { user: config.mail.user, pass: config.mail.pass },
  });
  await transport.sendMail({ from: `ArivuVazhi <${config.mail.from}>`, to: input.to, subject: input.subject, text: input.text });
}
