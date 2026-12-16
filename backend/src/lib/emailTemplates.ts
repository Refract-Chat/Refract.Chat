// Text and branded HTML templates used by EmailService.

// TODO i18n and localization support

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const DIVIDER = '<hr style="border:0;border-top:1px solid #1c2740;margin:0 0 16px 0;">';

// Inline styles and presentation tables keep the supplied design usable in mail clients.
// Body fragments below are built only from fixed markup and already-escaped values.
function emailLayout(title: string, preheader: string, siteName: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark light">
  <meta name="supported-color-schemes" content="dark light">
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background-color:#080d18;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#080d18;">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#080d18;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
          <tr>
            <td align="center" style="padding:0 0 24px 0;">
              <a href="https://refract.chat" style="text-decoration:none;">
                <img src="https://refract.chat/brand/icon-64.png" width="48" height="48" alt="Refract.Chat" style="display:inline-block;vertical-align:middle;border:0;outline:none;">
                <span style="display:inline-block;vertical-align:middle;margin-left:10px;font-family:${FONT};font-size:20px;font-weight:600;color:#e6ebf5;">${siteName}</span>
              </a>
            </td>
          </tr>
          <tr>
            <td style="background-color:#0f1626;border:1px solid #1c2740;border-radius:12px;padding:32px;font-family:${FONT};color:#c7d0e2;font-size:15px;line-height:1.6;">
              ${body}
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:24px 0 0 0;font-family:${FONT};font-size:12px;color:#6b7690;">
              Sent by ${siteName} · Powered by <a href="https://refract.chat" style="color:#6b7690;text-decoration:underline;">Refract.Chat</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function heading(title: string): string {
  return `<h1 style="margin:0 0 16px 0;font-size:20px;line-height:1.3;font-weight:600;color:#ffffff;">${title}</h1>`;
}

function greeting(userName: string): string {
  return `<p style="margin:0 0 12px 0;">Hi ${userName},</p>`;
}

function action(link: string, label: string, minutes: number): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px 0;">
    <tr>
      <td align="center" style="background-color:#5b8cff;border-radius:8px;">
        <a href="${link}" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">${label}</a>
      </td>
    </tr>
  </table>
  <p style="margin:0 0 8px 0;font-size:13px;color:#8d99b3;">This link is valid for ${minutes} minutes. If the button doesn’t work, copy and paste this address into your browser:</p>
  <p style="margin:0 0 24px 0;font-size:13px;word-break:break-all;"><a href="${link}" style="color:#7fa6ff;text-decoration:underline;">${link}</a></p>
  ${DIVIDER}`;
}

export const PASSWORD_RESET_SUBJECT = "Password reset request";

export function getPasswordResetText(link: string, detailsLink: string, userName: string, siteName: string): string {
  return `Hi ${userName},

You requested a password reset on ${siteName}. Click the link below to open the app and set a new password (valid for 5 minutes):

${link}

If you did not request this, please ignore this email.

---
If this wasn't you, you can view details and block further resets here:
${detailsLink}`;
}

export function getPasswordResetHtml(link: string, detailsLink: string, userName: string, siteName: string): string {
  [link, detailsLink, userName, siteName] = [link, detailsLink, userName, siteName].map(escapeHtml);
  return emailLayout(
    PASSWORD_RESET_SUBJECT,
    "Set a new password for your account.",
    siteName,
    heading("Reset your password") +
      greeting(userName) +
      `<p style="margin:0 0 24px 0;">You requested a password reset on ${siteName}. Click the button below to open the app and set a new password.</p>` +
      action(link, "Reset your password", 5) +
      `<p style="margin:0 0 16px 0;font-size:13px;color:#8d99b3;">If this wasn’t you, <a href="${detailsLink}" style="color:#7fa6ff;text-decoration:underline;">view details and block further resets</a>.</p>` +
      '<p style="margin:0;font-size:13px;color:#8d99b3;">If you did not request this, please ignore this email.</p>',
  );
}

export const EMAIL_VERIFICATION_SUBJECT = "Verify your email address";

export function getEmailVerificationText(link: string, userName: string, siteName: string): string {
  return `Hi ${userName},

Welcome to ${siteName}! Please verify your email address by clicking the link below. This link is valid for 5 minutes:

${link}

If you did not create this account, you can safely ignore this email.`;
}

export function getEmailVerificationHtml(link: string, userName: string, siteName: string): string {
  [link, userName, siteName] = [link, userName, siteName].map(escapeHtml);
  return emailLayout(
    EMAIL_VERIFICATION_SUBJECT,
    "Verify your email to finish setting up your account.",
    siteName,
    heading(EMAIL_VERIFICATION_SUBJECT) +
      greeting(userName) +
      `<p style="margin:0 0 24px 0;">Welcome to ${siteName}! Please verify your email address by clicking the button below.</p>` +
      action(link, "Verify your email", 5) +
      '<p style="margin:0;font-size:13px;color:#8d99b3;">If you did not create this account, you can safely ignore this email.</p>',
  );
}

export const EMAIL_CHANGE_SUBJECT = "Confirm your email change";

export function getEmailChangeText(link: string, userName: string, siteName: string): string {
  return `Hi ${userName},

You requested to change your email address on ${siteName}. Click the link below to confirm this change (valid for 30 minutes):

${link}

If you did not request this, you can safely ignore this email.`;
}

export function getEmailChangeHtml(link: string, userName: string, siteName: string): string {
  [link, userName, siteName] = [link, userName, siteName].map(escapeHtml);
  return emailLayout(
    EMAIL_CHANGE_SUBJECT,
    "Confirm the change to your account’s email address.",
    siteName,
    heading(EMAIL_CHANGE_SUBJECT) +
      greeting(userName) +
      `<p style="margin:0 0 24px 0;">You requested to change your email address on ${siteName}. Click the button below to confirm this change.</p>` +
      action(link, "Confirm email change", 30) +
      '<p style="margin:0;font-size:13px;color:#8d99b3;">If you did not request this, you can safely ignore this email.</p>',
  );
}

/** "name@example.com" becomes "n***@example.com": recognisable to its owner, not printed in full */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${address[0]}***${address.slice(at)}`;
}

export const EMAIL_ADD_SUBJECT = "Confirm your new email sign-in";

export function getEmailAddText(link: string, userName: string, siteName: string): string {
  return `Hi ${userName},

You asked to add an email sign-in to your account on ${siteName}. Click the link below to confirm this address (valid for 30 minutes):

${link}

If you did not request this, you can safely ignore this email. Nothing is added unless the link is used.`;
}

export function getEmailAddHtml(link: string, userName: string, siteName: string): string {
  [link, userName, siteName] = [link, userName, siteName].map(escapeHtml);
  return emailLayout(
    EMAIL_ADD_SUBJECT,
    "Confirm this address to add it as a sign-in to your account.",
    siteName,
    heading(EMAIL_ADD_SUBJECT) +
      greeting(userName) +
      `<p style="margin:0 0 24px 0;">You asked to add an email sign-in to your account on ${siteName}. Click the button below to confirm this address.</p>` +
      action(link, "Confirm email sign-in", 30) +
      '<p style="margin:0;font-size:13px;color:#8d99b3;">If you did not request this, you can safely ignore this email. Nothing is added unless the link is used.</p>',
  );
}

export const EMAIL_CHANGED_NOTICE_SUBJECT = "Your email address was changed";

// sent to the address the account had before, so its owner learns of a change they did not make.
// It carries no account-action link: the notice itself changes nothing.
export function getEmailChangedNoticeText(
  maskedNewEmail: string,
  userName: string,
  siteName: string,
  changedAt: string,
): string {
  return `Hi ${userName},

The email address on your ${siteName} account was changed to ${maskedNewEmail} at ${changedAt}. Every sign-in on the account has been ended.

If this was you, there is nothing more to do. If it was not, contact your instance administrator as soon as possible.`;
}

export function getEmailChangedNoticeHtml(
  maskedNewEmail: string,
  userName: string,
  siteName: string,
  changedAt: string,
): string {
  [maskedNewEmail, userName, siteName, changedAt] = [maskedNewEmail, userName, siteName, changedAt].map(escapeHtml);
  return emailLayout(
    EMAIL_CHANGED_NOTICE_SUBJECT,
    "The email address on your account was changed.",
    siteName,
    heading(EMAIL_CHANGED_NOTICE_SUBJECT) +
      greeting(userName) +
      `<p style="margin:0 0 16px 0;">The email address on your ${siteName} account was changed. Every sign-in on the account has been ended.</p>` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px 0;background-color:#0a111f;border-left:3px solid #f0b429;border-radius:4px;">
        <tr>
          <td style="padding:12px 16px;font-family:${FONT};font-size:14px;line-height:1.6;color:#c7d0e2;">
            <strong style="color:#ffffff;">New address:</strong> ${maskedNewEmail}<br>
            <strong style="color:#ffffff;">Changed at:</strong> ${changedAt}
          </td>
        </tr>
      </table>` +
      '<p style="margin:0 0 24px 0;">If this was you, there is nothing more to do. If it was not, contact your instance administrator as soon as possible.</p>' +
      DIVIDER +
      '<p style="margin:0;font-size:13px;color:#8d99b3;">This notice was sent to your previous address. It contains no account-action link and changes nothing.</p>',
  );
}

export const SIGN_UP_ATTEMPT_SUBJECT = "You already have an account";

// sent instead of a verification email when someone signs up with an address that already has
// an account, so the sign-up answer reveals nothing and the owner learns of the attempt
export function getSignUpAttemptText(signInLink: string, userName: string, siteName: string): string {
  return `Hi ${userName},

Someone tried to create a ${siteName} account with this email address, but it already has one.

If this was you, sign in instead: ${signInLink}
If you have forgotten your password, you can reset it from the sign-in page.

If it was not you, you can ignore this email. Nothing has changed.`;
}

export function getSignUpAttemptHtml(signInLink: string, userName: string, siteName: string): string {
  [signInLink, userName, siteName] = [signInLink, userName, siteName].map(escapeHtml);
  return emailLayout(
    SIGN_UP_ATTEMPT_SUBJECT,
    "Someone tried to sign up with this address.",
    siteName,
    heading(SIGN_UP_ATTEMPT_SUBJECT) +
      greeting(userName) +
      `<p style="margin:0 0 16px 0;">Someone tried to create a ${siteName} account with this email address, but it already has one.</p>` +
      `<p style="margin:0 0 24px 0;">If this was you, <a href="${signInLink}" style="color:#7fa6ff;text-decoration:underline;">sign in</a> instead. If you have forgotten your password, you can reset it from the sign-in page.</p>` +
      DIVIDER +
      '<p style="margin:0;font-size:13px;color:#8d99b3;">If it was not you, you can ignore this email. Nothing has changed.</p>',
  );
}
