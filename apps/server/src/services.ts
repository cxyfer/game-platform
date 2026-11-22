import { hash, verify } from '@node-rs/argon2';
import type { Logger, Mailer, PasswordHasher } from '@platform/core';
import nodemailer from 'nodemailer';
import type { Config } from './config';

/**
 * argon2id（@node-rs/argon2 預設演算法即為 argon2id）。
 * 參數採 OWASP 建議的最低值：19 MiB、2 次迭代、1 執行緒（D-PLAT-15）。
 */
export const argon2Hasher: PasswordHasher = {
  hash: (password) => hash(password, { memoryCost: 19_456, timeCost: 2, parallelism: 1 }),
  verify: async (h, password) => {
    try {
      return await verify(h, password);
    } catch {
      return false;
    }
  },
};

/** 有 SMTP 就寄信；沒有時依設定把信印到 log（D-PLAT-16）；都沒有就停用 Email 功能 */
export function createMailer(config: Config, log: Logger): Mailer | null {
  const e = config.env;
  // 主旨前面加上平台名稱，讓收件人認得是哪個網站寄的
  const brand = (subject: string) => `[${e.PLATFORM_NAME}] ${subject}`;
  if (e.SMTP_HOST) {
    const transport = nodemailer.createTransport({
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      secure: e.SMTP_SECURE,
      auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS ?? '' } : undefined,
    });
    return {
      async send(to, subject, text) {
        await transport.sendMail({ from: e.SMTP_FROM, to, subject: brand(subject), text });
      },
    };
  }
  if (config.mailToLog) {
    return {
      async send(to, subject, text) {
        log.info('mail (not sent: no SMTP configured)', { to, subject: brand(subject), text });
      },
    };
  }
  return null;
}
