import { createTransport } from 'nodemailer'
import type { RecoveryDelivery } from './recovery.js'

export async function gmailRecovery(secret: string | undefined) {
  const pass = secret?.replace(/\s/g, '')
  if (!pass) return undefined
  const user = 'ladiescollection1@gmail.com'
  const smtp = createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass },
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000,
    disableFileAccess: true, disableUrlAccess: true,
  })
  try {
    await Promise.race([smtp.verify(), new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('SMTP verification timed out')), 5000).unref()
    })])
  } catch {
    console.warn('Customer email unavailable. Check Gmail app password and SMTP connectivity.')
    return undefined
  }
  const send = async (email: string, subject: string, text: string, messageId?: string) => {
    await smtp.sendMail({ from: { name: 'Ladies Collections', address: user }, to: { name: '', address: email }, subject, text, messageId })
  }
  return {
    mode: 'verified-email',
    sendOrder: send,
    deliver: (email, link) => send(email, 'Reset your Ladies Collections password',
      'Choose a new password using this one-time link within 15 minutes.\n\n' + link +
      '\n\nKeep this link private. If you did not request a reset, you can ignore this email.'),
    verifyAddress: (email, code) => send(email, 'Verify your Ladies Collections email',
      'Enter this code on your signed-in account page within 15 minutes.\n\n' + code +
      '\n\nNever share this code. If you did not request it, ignore this email.'),
  } satisfies RecoveryDelivery & { sendOrder: typeof send }
}
