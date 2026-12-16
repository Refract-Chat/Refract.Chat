import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { SendMailOptions, Transporter } from "nodemailer";
import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import {
  EMAIL_PROVIDER,
  SMTP_HOST,
  SMTP_PORT,
  SMTP_USER,
  SMTP_PASSWORD,
  SMTP_FROM,
  AWS_SES_ACCESS_KEY_ID,
  AWS_SES_SECRET_ACCESS_KEY,
  AWS_SES_REGION,
  BASE_URL,
  BASE_DOMAIN,
} from "./const";
import { appLogger } from "../middleware/logging";
import {
  PASSWORD_RESET_SUBJECT,
  getPasswordResetText,
  getPasswordResetHtml,
  EMAIL_VERIFICATION_SUBJECT,
  getEmailVerificationText,
  getEmailVerificationHtml,
  EMAIL_CHANGE_SUBJECT,
  getEmailChangeText,
  getEmailChangeHtml,
  EMAIL_ADD_SUBJECT,
  getEmailAddText,
  getEmailAddHtml,
  EMAIL_CHANGED_NOTICE_SUBJECT,
  getEmailChangedNoticeText,
  getEmailChangedNoticeHtml,
  SIGN_UP_ATTEMPT_SUBJECT,
  getSignUpAttemptText,
  getSignUpAttemptHtml,
} from "./emailTemplates";

// simple email service wrapper supporting nodemailer (SMTP) and AWS SES
export default class EmailService {
  private static transporter: Transporter | null = null;
  private static sesClient: SESClient | null = null;

  // how mail leaves the server; "none" means nothing is configured and messages are discarded
  private static get via(): "ses" | "smtp" | "none" {
    if (EMAIL_PROVIDER === "ses") return "ses";
    return SMTP_HOST && SMTP_PORT ? "smtp" : "none";
  }

  // logged once at boot so a missing setting shows up before the first send fails
  static logConfiguration() {
    const from = SMTP_FROM || "noreply@example.com";
    if (this.via === "ses") appLogger.info(`Email delivery: AWS SES (${AWS_SES_REGION}) from ${from}`);
    else if (this.via === "smtp") appLogger.info(`Email delivery: SMTP ${SMTP_HOST}:${SMTP_PORT} from ${from}`);
    else appLogger.warn("Email delivery: not configured, emails will not be delivered");
  }

  private static getTransporter() {
    if (this.transporter) return this.transporter;

    if (!SMTP_HOST || !SMTP_PORT) {
      // stub transporter that renders the message and discards it
      this.transporter = nodemailer.createTransport({
        jsonTransport: true,
      });
      return this.transporter;
    }

    // use smtp options type so we can include host/port/auth
    const opts: SMTPTransport.Options = {
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
    };

    if (SMTP_USER) {
      opts.auth = { user: SMTP_USER, pass: SMTP_PASSWORD || "" };
    }

    this.transporter = nodemailer.createTransport(opts);
    return this.transporter;
  }

  private static getSesClient() {
    if (this.sesClient) return this.sesClient;

    // without explicit keys, the AWS SDK finds credentials itself (env, profile, IAM role)
    const credentials =
      AWS_SES_ACCESS_KEY_ID && AWS_SES_SECRET_ACCESS_KEY
        ? { accessKeyId: AWS_SES_ACCESS_KEY_ID, secretAccessKey: AWS_SES_SECRET_ACCESS_KEY }
        : undefined;

    this.sesClient = new SESClient({ region: AWS_SES_REGION, credentials });
    return this.sesClient;
  }

  // `kind` names the message in logs ("email-verification", ...); content is never logged since it holds tokens
  static async sendMail(options: SendMailOptions, kind: string) {
    const via = this.via;
    appLogger.info("sending email", { kind, via });
    try {
      const info = via === "ses" ? await this.sendMailViaSes(options) : await this.getTransporter().sendMail(options);
      if (via === "none") appLogger.warn("email NOT delivered: no email provider configured", { kind });
      else appLogger.info("email sent", { kind, via, messageId: info.messageId });
      return info;
    } catch (err: any) {
      // SES errors carry `name` and a descriptive `message`, SMTP errors a `code`
      appLogger.error("failed to send email", { kind, via, name: err?.name, message: err?.message, code: err?.code });
      throw err;
    }
  }

  private static extractEmailAddress(addr: any): string {
    if (!addr) return SMTP_FROM || "noreply@example.com";
    if (typeof addr === "string") return addr;
    return addr.address || addr.name || "noreply@example.com";
  }

  private static extractEmailAddresses(addresses: any): string[] {
    if (!addresses) return [];
    const addrs = Array.isArray(addresses) ? addresses : [addresses];
    return addrs.map((addr: any) => (typeof addr === "string" ? addr : addr.address || addr.name || ""));
  }

  private static extractTextContent(content: any): string {
    if (!content) return "";
    if (typeof content === "string") return content;
    if (Buffer.isBuffer(content)) return content.toString("utf-8");
    return "";
  }

  private static async sendMailViaSes(options: SendMailOptions) {
    const client = this.getSesClient();

    const from = this.extractEmailAddress(options.from);
    const toAddresses = this.extractEmailAddresses(options.to);
    const subject = options.subject || "";
    const html = this.extractTextContent(options.html);
    const text = this.extractTextContent(options.text);

    if (toAddresses.length === 0) {
      throw new Error("No recipient email addresses provided");
    }

    const command = new SendEmailCommand({
      Source: from,
      Destination: {
        ToAddresses: toAddresses,
      },
      Message: {
        Subject: {
          Data: subject,
          Charset: "UTF-8",
        },
        Body: {
          Html: {
            Data: html,
            Charset: "UTF-8",
          },
          Text: {
            Data: text,
            Charset: "UTF-8",
          },
        },
      },
    });

    const response = await client.send(command);

    return {
      messageId: response.MessageId,
      response,
    };
  }

  /**
   * Send a password reset email containing a clickable link with the reset token.
   *
   * @param to       recipient email address
   * @param token    reset JWT issued by TokenService
   * @param userName user's name for personalization
   * @param siteName site/app name for the email
   */
  static async sendPasswordReset(to: string, token: string, userName: string) {
    // build base URL for emails
    const urlBase = BASE_URL;
    const link = `${urlBase}/reset/complete?resetToken=${encodeURIComponent(token)}`;
    const detailsLink = `${urlBase}/reset/block?resetToken=${encodeURIComponent(token)}&details=true`;

    const subject = PASSWORD_RESET_SUBJECT;
    const text = getPasswordResetText(link, detailsLink, userName, BASE_DOMAIN || "Refract.Chat");
    const html = getPasswordResetHtml(link, detailsLink, userName, BASE_DOMAIN || "Refract.Chat");

    await this.sendMail({ to, subject, text, html, from: SMTP_FROM }, "password-reset");
  }

  /**
   * Send an email verification email containing a clickable link with the validation token.
   *
   * @param to       recipient email address
   * @param token    validation JWT issued by TokenService
   * @param userName user's name for personalization
   */
  static async sendEmailVerification(to: string, token: string, userName: string) {
    // build base URL for emails
    const urlBase = BASE_URL;
    const link = `${urlBase}/verify-email?validationToken=${encodeURIComponent(token)}`;

    const subject = EMAIL_VERIFICATION_SUBJECT;
    const text = getEmailVerificationText(link, userName, BASE_DOMAIN || "Refract.Chat");
    const html = getEmailVerificationHtml(link, userName, BASE_DOMAIN || "Refract.Chat");

    await this.sendMail({ to, subject, text, html, from: SMTP_FROM }, "email-verification");
  }

  /**
   * Send an email change confirmation email containing a clickable link with the validation token.
   *
   * @param to       recipient email address (the new email)
   * @param token    validation JWT issued by TokenService
   * @param userName user's name for personalization
   */
  static async sendEmailChangeVerification(to: string, token: string, userName: string) {
    // build base URL for emails
    const urlBase = BASE_URL;
    const link = `${urlBase}/change-email?validationToken=${encodeURIComponent(token)}`;

    const subject = EMAIL_CHANGE_SUBJECT;
    const text = getEmailChangeText(link, userName, BASE_DOMAIN || "Refract.Chat");
    const html = getEmailChangeHtml(link, userName, BASE_DOMAIN || "Refract.Chat");

    await this.sendMail({ to, subject, text, html, from: SMTP_FROM }, "email-change");
  }

  /**
   * Send a confirmation for adding an email sign-in to an account that has none.
   *
   * @param to       the address being added
   * @param token    validation JWT issued by TokenService
   * @param userName user's name for personalization
   */
  static async sendEmailAddVerification(to: string, token: string, userName: string) {
    const link = `${BASE_URL}/add-email?validationToken=${encodeURIComponent(token)}`;
    const siteName = BASE_DOMAIN || "Refract.Chat";

    const text = getEmailAddText(link, userName, siteName);
    const html = getEmailAddHtml(link, userName, siteName);

    await this.sendMail({ to, subject: EMAIL_ADD_SUBJECT, text, html, from: SMTP_FROM }, "email-add");
  }

  /**
   * Tell the address an account had before that its email was changed. Sent after the
   * change commits, and carries no account-action link: it only informs.
   *
   * @param to             the previous address
   * @param maskedNewEmail the new address, masked so the notice does not repeat it in full
   * @param userName       user's name for personalization
   */
  static async sendEmailChangedNotice(to: string, maskedNewEmail: string, userName: string) {
    const siteName = BASE_DOMAIN || "Refract.Chat";
    const changedAt = new Date().toUTCString();

    const text = getEmailChangedNoticeText(maskedNewEmail, userName, siteName, changedAt);
    const html = getEmailChangedNoticeHtml(maskedNewEmail, userName, siteName, changedAt);

    await this.sendMail(
      { to, subject: EMAIL_CHANGED_NOTICE_SUBJECT, text, html, from: SMTP_FROM },
      "email-changed-notice",
    );
  }

  /**
   * Tell the owner of an address that someone tried to sign up with it. Sent instead of a
   * verification email, so a sign-up doesn't reveal which addresses have accounts.
   */
  static async sendSignUpAttemptNotice(to: string, userName: string) {
    const siteName = BASE_DOMAIN || "Refract.Chat";
    const signInLink = BASE_URL || "";
    const text = getSignUpAttemptText(signInLink, userName, siteName);
    const html = getSignUpAttemptHtml(signInLink, userName, siteName);
    await this.sendMail({ to, subject: SIGN_UP_ATTEMPT_SUBJECT, text, html, from: SMTP_FROM }, "sign-up-attempt");
  }
}
