import express, { Router } from "express";
import argon2 from "argon2";
import rateLimit from "express-rate-limit";
import { deleteStudentAccount } from "../account.js";
import { audit } from "../auth.js";
import { User } from "../models.js";

/**
 * Public web pages Google Play asks for: the privacy policy and a way to delete an account
 * without the app. Plain HTML, no scripts.
 */
export const publicPagesRouter = Router();

export const OWNER_NAME = "Sathishkumar";
export const CONTACT_EMAIL = "sathish.m15998@gmail.com";
const UPDATED = "16 December 2026";

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function page(title: string, body: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · ArivuVazhi</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans Tamil", sans-serif; margin: 0; background: #f3f7fd; color: #102a56; line-height: 1.6; }
  main { max-width: 760px; margin: 0 auto; padding: 28px 20px 60px; }
  h1 { font-size: 28px; margin: 8px 0 4px; } h2 { font-size: 19px; margin: 28px 0 6px; }
  .muted { color: #5b6b86; font-size: 14px; } .card { background: #fff; border: 1px solid #dbe5f3; border-radius: 16px; padding: 18px 20px; margin: 16px 0; }
  label { display: block; font-weight: 600; margin: 14px 0 6px; }
  input[type=email], input[type=password] { width: 100%; box-sizing: border-box; padding: 12px; border: 1px solid #c4d3ea; border-radius: 10px; font-size: 16px; }
  .check { display: flex; gap: 10px; align-items: flex-start; font-weight: 400; }
  button { margin-top: 18px; background: #c62828; color: #fff; border: 0; border-radius: 12px; padding: 13px 20px; font-size: 16px; font-weight: 700; cursor: pointer; }
  .ok { border-color: #8fd19e; background: #effaf1; } .bad { border-color: #f1a7a7; background: #fff3f3; }
  a { color: #1565c0; } ul { padding-left: 22px; }
</style>
</head>
<body><main>
<p class="muted">ArivuVazhi</p>
${body}
</main></body>
</html>`;
}

const privacyHtml = page(
  "Privacy policy",
  `<h1>Privacy policy</h1>
<p class="muted">Last updated: ${UPDATED}</p>
<p>ArivuVazhi is a government exam preparation app (Android and web) run by ${OWNER_NAME}, India. This policy explains what we collect, why, who helps us process it, and how you can delete it.</p>

<h2>What we collect</h2>
<ul>
<li><b>Account:</b> name, email address and password (stored only as a secure hash).</li>
<li><b>Profile (optional):</b> mobile number, education, past exam attempts, the exam you prepare for, app and question language, and a profile photo if you add one.</li>
<li><b>Learning activity:</b> practice and mock test answers, scores, study streak, planner tasks, notes, bookmarks and question reports.</li>
<li><b>AI Tutor:</b> the messages, images and voice notes you send to the tutor, and the short learning notes it keeps when “AI learning memory” is on (you can turn it off or clear it in the app).</li>
<li><b>Support:</b> messages and feedback you send us.</li>
<li><b>App and device:</b> an app installation ID, app version, notification settings and the IP address of requests, used for security, abuse limits and app updates.</li>
</ul>
<p>We do not show ads, we do not sell your data, and the app has no third-party analytics or advertising trackers.</p>

<h2>Why we use it</h2>
<ul>
<li>To run your account and show your progress, practice, mock tests and study plan.</li>
<li>To answer your questions in the AI Tutor and to create and check practice questions.</li>
<li>To send study reminders and, if you ask, a password reset code by email.</li>
<li>To keep the service safe (limits against misuse) and to fix problems you report.</li>
</ul>

<h2>Who processes it for us</h2>
<ul>
<li><b>OpenAI (ChatGPT)</b> and <b>Google (Gemini)</b>: receive the AI Tutor messages, images and voice notes you send, and question text, to produce answers and questions. Your name, email and phone number are not sent with them.</li>
<li><b>MongoDB Atlas</b>: stores the app database. <b>Render</b>: hosts the server.</li>
<li><b>Google (Gmail)</b>: sends password reset emails. <b>Google Drive</b>: stores study material files uploaded by our team.</li>
</ul>
<p>Data travels over encrypted connections (HTTPS). Other students cannot see your answers, scores or messages.</p>

<h2>How long we keep it</h2>
<p>We keep your data while your account exists. When you delete your account, your profile, photo, practice and mock history, notes, bookmarks, planner, tutor chats and memory, support messages and sign-in sessions are deleted. We keep only a security log entry that the account was deleted and anonymous AI usage counts (with no personal content). Records of AI usage are removed after 40 days.</p>

<h2>Your choices</h2>
<ul>
<li>Change your profile in the app: Profile → Edit profile.</li>
<li>Turn AI learning memory off or clear it: Profile → AI learning memory.</li>
<li>Delete your account in the app (Profile → Settings → Delete account) or on the web: <a href="/delete-account">delete my account</a>.</li>
</ul>

<h2>Children</h2>
<p>ArivuVazhi is meant for people preparing for government exams and is not directed at children under 13.</p>

<h2>Changes and contact</h2>
<p>If this policy changes we will update the date above. Questions or requests: ${OWNER_NAME}, <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.</p>

<h2>சுருக்கம் (தமிழில்)</h2>
<p>உங்கள் பெயர், மின்னஞ்சல், விருப்பமான சுயவிவர விவரங்கள், பயிற்சி மற்றும் மாதிரித் தேர்வு முடிவுகள், AI Tutor உரையாடல்கள் ஆகியவற்றை உங்கள் கணக்கை இயக்க மட்டுமே பயன்படுத்துகிறோம். விளம்பரம் இல்லை; தரவை விற்பதில்லை. AI பதில்களுக்காக உங்கள் கேள்விகள் OpenAI / Google Gemini-க்கு அனுப்பப்படும். கணக்கை எப்போது வேண்டுமானாலும் செயலியில் அல்லது <a href="/delete-account">இந்தப் பக்கத்தில்</a> நீக்கலாம்.</p>`,
);

function deletePage(message = "", tone: "" | "ok" | "bad" = "") {
  const note = message ? `<div class="card ${tone}"><b>${escape(message)}</b></div>` : "";
  if (tone === "ok") {
    return page("Account deleted", `<h1>Account deleted</h1>${note}<p>Thank you for learning with ArivuVazhi. All the best for your exam.</p>`);
  }
  return page(
    "Delete your account",
    `<h1>Delete your ArivuVazhi account</h1>
<p>This removes your account and its data: profile and photo, practice and mock history, notes, bookmarks, planner, AI Tutor chats and memory, support messages and sign-in sessions. It cannot be undone. See the <a href="/privacy">privacy policy</a> for what is kept.</p>
<p class="muted">You can also delete it in the app: Profile → Settings → Delete account. Forgot your password? Use “Forgot password?” on the app's sign-in screen first, or email <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a> from your account's email address.</p>
${note}
<form class="card" method="post" action="/delete-account">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <label class="check"><input type="checkbox" name="confirm" value="DELETE" required> I understand my account and data will be deleted for good.</label>
  <button type="submit">Delete my account</button>
</form>`,
  );
}

publicPagesRouter.get("/privacy", (_req, res) => {
  res.type("html").send(privacyHtml);
});

publicPagesRouter.get("/delete-account", (_req, res) => {
  res.type("html").send(deletePage());
});

const deleteLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).type("html").send(deletePage("Too many tries. Please wait 15 minutes and try again.", "bad"));
  },
});

publicPagesRouter.post("/delete-account", deleteLimit, express.urlencoded({ extended: false, limit: "10kb" }), async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (req.body?.confirm !== "DELETE" || !email || !password) {
    return res.status(400).type("html").send(deletePage("Fill in your email and password and tick the box to confirm.", "bad"));
  }
  try {
    const user = await User.findOne({ email }).select("+passwordHash");
    const ok = user && user.role === "student" && (await argon2.verify(user.passwordHash, password.slice(0, 128)));
    if (!user || !ok) return res.status(400).type("html").send(deletePage("Email or password is not correct.", "bad"));
    await audit(user.id, "account_delete", "user", user.id, { via: "web" });
    await deleteStudentAccount(user.id);
    res.type("html").send(deletePage("Your account and its data have been deleted.", "ok"));
  } catch (error) {
    console.warn(`Web account deletion failed: ${error instanceof Error ? error.message : error}`);
    res.status(500).type("html").send(deletePage(`Something went wrong. Please try again, or email ${CONTACT_EMAIL}.`, "bad"));
  }
});
