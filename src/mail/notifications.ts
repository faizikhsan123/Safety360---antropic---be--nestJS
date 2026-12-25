import type { MailMessage } from './mail.service';

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** Laravel's ResetPassword notification, with the SAFETY360 link (FRONTEND_URL/reset-password?token=..&email=..). */
export function resetPasswordUrl(frontendUrl: string, token: string, email: string): string {
  return `${frontendUrl}/reset-password?${new URLSearchParams({ token, email }).toString()}`;
}

export function resetPasswordMail(to: string, url: string, expireMinutes: number): MailMessage {
  const lines = [
    'You are receiving this email because we received a password reset request for your account.',
    `This password reset link will expire in ${expireMinutes} minutes.`,
    'If you did not request a password reset, no further action is required.',
  ];
  return {
    to,
    subject: 'Reset Password Notification',
    text: `Hello!\n\n${lines[0]}\n\nReset Password: ${url}\n\n${lines[1]}\n${lines[2]}\n\nRegards,\nSAFETY360`,
    html: `<p>Hello!</p><p>${lines[0]}</p><p><a href="${escapeHtml(url)}">Reset Password</a></p><p>${lines[1]}</p><p>${lines[2]}</p><p>Regards,<br>SAFETY360</p>`,
  };
}

/** Port of App\Notifications\SignInEmailChanged: goes to the OLD address when the sign-in email changes. */
export function signInEmailChangedMail(to: string, newEmail: string): MailMessage {
  const lines = [
    `Your SAFETY360 sign-in email was changed to ${newEmail}.`,
    'If you did not make this change, contact your IT administrator immediately.',
  ];
  return {
    to,
    subject: 'Your SAFETY360 sign-in email was changed',
    text: `Hello!\n\n${lines[0]}\n${lines[1]}\n\nRegards,\nSAFETY360`,
    html: `<p>Hello!</p><p>${escapeHtml(lines[0])}</p><p>${lines[1]}</p><p>Regards,<br>SAFETY360</p>`,
  };
}
