/**
 * Auth email templates for True Diet.
 *
 * Plain text plus a small inline-styled HTML alternative. No external assets,
 * no trackers, no marketing content - these are transactional messages.
 */

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SHELL_CSS = [
  "body{margin:0;background:#F5F9FB;font-family:Arial,Helvetica,sans-serif;color:#17324D}",
  ".wrap{padding:24px 12px}",
  ".card{max-width:560px;margin:0 auto;background:#fff;border:1px solid #D8E5EC;border-radius:12px;padding:32px 28px}",
  ".brand{font-size:16px;letter-spacing:2px;font-weight:800;color:#054B70;text-transform:uppercase;margin:0 0 4px}",
  ".tagline{font-size:12px;line-height:1.5;color:#64A826;margin:0 0 24px}",
  "h1{font-size:22px;line-height:1.3;margin:0 0 14px;color:#054B70}",
  "p{font-size:15px;line-height:1.6;margin:0 0 14px;color:#334B5E}",
  ".btn{display:block;text-align:center;background:#054B70;color:#fff;text-decoration:none;border-radius:8px;padding:15px 22px;font-size:16px;font-weight:700;margin:22px 0 6px}",
  ".alt{font-size:12px;line-height:1.5;color:#6B7C7A;word-break:break-word}",
  ".note{font-size:12px;line-height:1.6;color:#6B7C7A;border-top:1px solid #E3EDF2;padding-top:16px;margin-top:8px}",
  ".footer{font-size:11px;line-height:1.5;color:#6B7C7A;margin-top:24px}",
].join("");

function shell(title: string, bodyHtml: string): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><style>${SHELL_CSS}</style>` +
    `<title>${escapeHtml(title)}</title></head>` +
    `<body style="margin:0;background:#F5F9FB;font-family:Arial,Helvetica,sans-serif;color:#17324D;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F5F9FB;"><tr><td align="center" style="padding:24px 12px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#FFFFFF;border:1px solid #D8E5EC;border-radius:12px;"><tr><td style="padding:32px 28px;">` +
    `<p style="font-size:16px;letter-spacing:2px;font-weight:800;color:#054B70;text-transform:uppercase;margin:0 0 4px;">TRUE DIET</p>` +
    `<p style="font-size:12px;line-height:1.5;color:#64A826;margin:0 0 24px;">Real Nutrition. Real Science. Real Results.</p>` +
    `${bodyHtml}` +
    `<p style="font-size:11px;line-height:1.5;color:#6B7C7A;margin:24px 0 0;">TRUE DIET · Evidence-based nutrition education</p>` +
    `</td></tr></table></td></tr></table></body></html>`
  );
}

export interface PasswordResetTemplate {
  subject: string;
  text: string;
  html: string;
}

/**
 * @param url the full link that opens the password reset form
 * @param expiresMinutes value better-auth will actually enforce
 */
export function passwordResetEmail(
  name: string,
  url: string,
  expiresMinutes = 60
): PasswordResetTemplate {
  const safeName = name || "there";
  const subject = "Reset your True Diet password";
  const text =
    `Hi ${safeName},\n\n` +
    `Someone asked to reset the password for your True Diet account.\n\n` +
    `Set a new password here (valid for ${expiresMinutes} minutes):\n${url}\n\n` +
    `If you did not request this, you can safely ignore this email - your password stays unchanged.\n\n` +
    `This link can be used only once. If it has already been used, or if it expires, request a new link from the app.\n\n` +
    `True Diet\n` +
    `Registered Dietitian nutrition education\n`;

  const html = shell(
    subject,
    `<h1>Hi ${escapeHtml(safeName)},</h1>` +
      `<p>Someone asked to reset the password for your True Diet account.</p>` +
      `<a class="btn" href="${escapeHtml(url)}" style="display:block;text-align:center;background:#054B70;color:#FFFFFF;text-decoration:none;border-radius:8px;padding:15px 22px;font-size:16px;font-weight:700;margin:22px 0 6px;">Set a new password</a>` +
      `<p class="alt">This link is valid for ${expiresMinutes} minutes and can be used only once.</p>` +
      `<p class="alt">${escapeHtml(url)}</p>` +
      `<p class="note">If you did not request this, you can safely ignore this email - ` +
      `your password stays unchanged. If it has already been used, or if it expires, ` +
      `request a new link from the app.</p>`
  );

  return { subject, text, html };
}

export interface EmailVerificationTemplate {
  subject: string;
  text: string;
  html: string;
}

export function emailVerificationEmail(
  name: string,
  url: string,
  expiresMinutes = 60
): EmailVerificationTemplate {
  const safeName = name || "there";
  const subject = "Verify your email for True Diet";
  const text =
    `Hi ${safeName},\n\n` +
    `Confirm this address to finish setting up your True Diet account:\n${url}\n\n` +
    `This link is valid for ${expiresMinutes} minutes.\n\n` +
    `If you did not create this account, you can ignore this email.\n\n` +
    `True Diet\n`;

  const html = shell(
    subject,
    `<h1>Confirm your email</h1>` +
      `<p>Hi ${escapeHtml(safeName)}, confirm this address to finish setting up your True Diet account.</p>` +
      `<a class="btn" href="${escapeHtml(url)}" style="display:block;text-align:center;background:#054B70;color:#FFFFFF;text-decoration:none;border-radius:8px;padding:15px 22px;font-size:16px;font-weight:700;margin:22px 0 6px;">Verify my email</a>` +
      `<p class="alt">Valid for ${expiresMinutes} minutes.</p>` +
      `<p class="alt">${escapeHtml(url)}</p>` +
      `<p class="note">If you did not create this account, you can ignore this email.</p>`
  );

  return { subject, text, html };
}

export interface TransactionalEmailTemplate { subject: string; text: string; html: string; }

export function welcomeEmail(name: string, nextUrl: string): TransactionalEmailTemplate {
  const safeName = name || "there";
  const subject = "Welcome to True Diet";
  const text = `Hi ${safeName},\n\nWelcome to True Diet — Real Nutrition. Real Science. Real Results.\n\nContinue your nutrition profile here:\n${nextUrl}\n\nTrue Diet\n`;
  const html = shell(subject,
    `<h1>Welcome to True Diet</h1>` +
    `<p>Hi ${escapeHtml(safeName)}, your account is ready for evidence-based nutrition education and practical tools.</p>` +
    `<a class="btn" href="${escapeHtml(nextUrl)}" style="display:block;text-align:center;background:#054B70;color:#FFFFFF;text-decoration:none;border-radius:8px;padding:15px 22px;font-size:16px;font-weight:700;margin:22px 0 6px;">Continue to True Diet</a>`
  );
  return { subject, text, html };
}

export function passwordChangedEmail(name: string, supportUrl: string): TransactionalEmailTemplate {
  const safeName = name || "there";
  const subject = "Your True Diet password was changed";
  const text = `Hi ${safeName},\n\nYour True Diet password was changed successfully. If you did not make this change, contact support immediately:\n${supportUrl}\n\nTrue Diet\n`;
  const html = shell(subject,
    `<h1>Password changed</h1>` +
    `<p>Hi ${escapeHtml(safeName)}, your True Diet password was changed successfully.</p>` +
    `<p class="note">If you did not make this change, contact support immediately.</p>` +
    `<a class="btn" href="${escapeHtml(supportUrl)}" style="display:block;text-align:center;background:#054B70;color:#FFFFFF;text-decoration:none;border-radius:8px;padding:15px 22px;font-size:16px;font-weight:700;margin:22px 0 6px;">Contact support</a>`
  );
  return { subject, text, html };
}
