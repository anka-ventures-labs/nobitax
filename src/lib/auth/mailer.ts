import { Resend } from "resend";

export type AuthEmailKind = "verification" | "password_reset";

export interface CapturedAuthEmail {
  kind: AuthEmailKind;
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  url: string;
  token?: string;
  sentAt: string;
}

export interface SendAuthEmailInput {
  to: string;
  name?: string | null;
  url: string;
  token?: string;
}

const DEFAULT_EMAIL_FROM = "Nobitax <no-reply@nobitax.atumplatform.com>";
const MAX_CAPTURED_EMAILS = 50;

declare global {
  var __nobitaxCapturedAuthEmails: CapturedAuthEmail[] | undefined;
}

function getCapturedStore(): CapturedAuthEmail[] {
  if (!globalThis.__nobitaxCapturedAuthEmails) {
    globalThis.__nobitaxCapturedAuthEmails = [];
  }
  return globalThis.__nobitaxCapturedAuthEmails;
}

export function getCapturedAuthEmails(): readonly CapturedAuthEmail[] {
  return [...getCapturedStore()];
}

export function clearCapturedAuthEmails(): void {
  const store = getCapturedStore();
  store.length = 0;
}

function recordCapturedEmail(entry: CapturedAuthEmail): void {
  const store = getCapturedStore();
  store.push(entry);
  while (store.length > MAX_CAPTURED_EMAILS) {
    store.shift();
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function maskEmailForLog(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  const prefix = local.length <= 2 ? local[0] ?? "*" : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

function resolveFromAddress(): string {
  return process.env.NOBITAX_EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM;
}

function renderEmailShell(params: {
  heading: string;
  greeting: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  footnote: string;
}): string {
  const safeHeading = escapeHtml(params.heading);
  const safeGreeting = escapeHtml(params.greeting);
  const safeCtaLabel = escapeHtml(params.ctaLabel);
  const safeCtaUrl = escapeHtml(params.ctaUrl);
  const safeFootnote = escapeHtml(params.footnote);

  return `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;padding:24px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="padding:28px 28px 12px 28px;">
        <div style="font-size:15px;font-weight:700;color:#0f172a;letter-spacing:-0.01em;">Nobitax</div>
        <h1 style="margin:12px 0 0 0;font-size:20px;line-height:1.35;color:#0f172a;">${safeHeading}</h1>
      </td>
    </tr>
    <tr>
      <td style="padding:8px 28px 24px 28px;font-size:15px;line-height:1.6;color:#334155;">
        <p style="margin:0 0 12px 0;">${safeGreeting}</p>
        ${params.bodyHtml}
        <div style="margin:24px 0;">
          <a href="${safeCtaUrl}" style="display:inline-block;padding:12px 22px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:15px;">${safeCtaLabel}</a>
        </div>
        <p style="margin:0 0 8px 0;font-size:13px;color:#64748b;">Nếu nút trên không hoạt động, bạn có thể sao chép và dán đường dẫn này vào trình duyệt:</p>
        <p style="margin:0 0 16px 0;font-size:12px;word-break:break-all;color:#475569;">${safeCtaUrl}</p>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0 16px 0;" />
        <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">${safeFootnote}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function deliverAuthEmail(entry: CapturedAuthEmail): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    recordCapturedEmail(entry);
    if (process.env.NODE_ENV !== "test") {
      console.info(
        JSON.stringify({
          event: "nobitax_auth_email_captured",
          kind: entry.kind,
          to: maskEmailForLog(entry.to),
          subject: entry.subject,
          mode: "console_fallback",
          sentAt: entry.sentAt,
        }),
      );
    }
    return;
  }

  const resend = new Resend(apiKey);
  const { error } = await resend.emails.send({
    from: entry.from,
    to: entry.to,
    subject: entry.subject,
    html: entry.html,
    text: entry.text,
  });

  if (error) {
    throw new Error(`Resend auth email delivery failed: ${error.message}`);
  }
}

export async function sendVerificationAuthEmail(
  input: SendAuthEmailInput,
): Promise<void> {
  const displayName = input.name?.trim();
  const greeting = displayName ? `Chào ${displayName},` : "Chào bạn,";
  const subject = "Xác nhận email cho tài khoản Nobitax của bạn";
  const html = renderEmailShell({
    heading: "Xác nhận địa chỉ email của bạn",
    greeting,
    bodyHtml:
      '<p style="margin:0 0 12px 0;">Cảm ơn bạn đã đăng ký Nobitax. Vui lòng bấm nút bên dưới để xác nhận địa chỉ email và bảo vệ tài khoản hồ sơ thuế của bạn.</p>',
    ctaLabel: "Xác nhận email",
    ctaUrl: input.url,
    footnote:
      "Đường dẫn xác nhận có hiệu lực trong 1 giờ. Nếu bạn không tạo tài khoản Nobitax, bạn có thể bỏ qua email này một cách an toàn.",
  });
  const text = [
    greeting,
    "",
    "Cảm ơn bạn đã đăng ký Nobitax.",
    "Vui lòng mở đường dẫn sau để xác nhận địa chỉ email của bạn (có hiệu lực trong 1 giờ):",
    input.url,
    "",
    "Nếu bạn không tạo tài khoản Nobitax, bạn có thể bỏ qua email này.",
  ].join("\n");

  await deliverAuthEmail({
    kind: "verification",
    to: input.to.trim().toLowerCase(),
    from: resolveFromAddress(),
    subject,
    html,
    text,
    url: input.url,
    token: input.token,
    sentAt: new Date().toISOString(),
  });
}

export async function sendPasswordResetAuthEmail(
  input: SendAuthEmailInput,
): Promise<void> {
  const displayName = input.name?.trim();
  const greeting = displayName ? `Chào ${displayName},` : "Chào bạn,";
  const subject = "Đặt lại mật khẩu Nobitax";
  const html = renderEmailShell({
    heading: "Yêu cầu đặt lại mật khẩu",
    greeting,
    bodyHtml:
      '<p style="margin:0 0 12px 0;">Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản Nobitax của bạn. Bấm nút bên dưới để chọn mật khẩu mới.</p>',
    ctaLabel: "Đặt lại mật khẩu",
    ctaUrl: input.url,
    footnote:
      "Đường dẫn này chỉ dùng được một lần và có hiệu lực trong 1 giờ. Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này — mật khẩu hiện tại của bạn vẫn được giữ nguyên.",
  });
  const text = [
    greeting,
    "",
    "Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản Nobitax của bạn.",
    "Mở đường dẫn sau để đặt mật khẩu mới (chỉ dùng được một lần, có hiệu lực trong 1 giờ):",
    input.url,
    "",
    "Nếu bạn không gửi yêu cầu này, bạn có thể bỏ qua email này.",
  ].join("\n");

  await deliverAuthEmail({
    kind: "password_reset",
    to: input.to.trim().toLowerCase(),
    from: resolveFromAddress(),
    subject,
    html,
    text,
    url: input.url,
    token: input.token,
    sentAt: new Date().toISOString(),
  });
}
