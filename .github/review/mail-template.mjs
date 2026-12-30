import { rejectionCopy } from './rejection-copy.mjs';

// Only server-owned layouts and link destinations can be sent. The web
// preview uses these same literal fields, rendered as text in the DOM.
const sender = 'DermLab <notifications@dermlab.ai>';
const validProject = /^[a-z0-9][a-z0-9-]{0,79}$/;
const dashboard = 'https://dermlab.ai/projects/';

const htmlText = (value) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

function plainText(value, length, fallback) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > length ||
    /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|https?:|www\.|\b[\w-]+\.[a-z]{2,}\b|@/i.test(value)
  )
    return fallback;
  return value.trim();
}

function render({ subject, title, intro, reason, instructions, url, action, footer }) {
  const note = reason
    ? '<p style="margin:0 0 18px;padding:12px 16px;border-left:3px solid #ff855d;background:#faf8f4;overflow-wrap:anywhere">' +
      '<strong>Reason</strong><br>' + htmlText(reason).replaceAll('\n', '<br>') + '</p>\n'
    : '';
  return {
    from: sender,
    subject,
    text: [title, intro, ...(reason ? ['Reason\n' + reason] : []), instructions, action + '\n' + url, 'The DermLab team', footer].join('\n\n'),
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${htmlText(subject)}</title></head>
<body style="margin:0;background:#f6f4ef;color:#211f1c;font:16px Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:25px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:545px;background:#fff;border:1px solid #e4e0d9;border-radius:14px;border-spacing:0">
<tr><td style="padding:22px 6%;background:#131210;color:#fff;border-radius:13px 13px 0 0;font-size:24px;font-weight:bold;letter-spacing:-1px">DermLab<span style="color:#ff7950">.</span></td></tr>
<tr><td style="padding:32px 6%;line-height:1.55">
<h1 style="margin:0 0 16px;letter-spacing:-.7px;font-size:28px;line-height:1.15">${htmlText(title).replace('Derm1M Review', 'Derm1M&nbsp;Review').replace(' 🎉', '&nbsp;🎉')}</h1>
<p style="margin:0 0 14px">${htmlText(intro).replaceAll('\n', '<br>')}</p>
${note}<p style="margin:0 0 24px">${htmlText(instructions)}</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#ff855d;border-radius:30px;mso-padding-alt:14px 24px">
<a href="${htmlText(url)}" style="display:inline-block;padding:14px 24px;color:#1a1411;text-decoration:none;font-size:16px;line-height:20px;font-weight:bold">${htmlText(action)} &nbsp;→</a></td></tr></table>
<p style="margin:25px 0 0">The DermLab team</p></td></tr>
<tr><td style="border-top:1px solid #eeeae4;padding:18px 6%;font-size:13px;line-height:1.55;color:#726d68">${htmlText(footer)}</td></tr>
</table></td></tr></table></body></html>`,
  };
}

// Template 1. Project admins supply plain text. The sender, project link,
// decision and sign-in guidance always come from the service.
export function approvalMessage(project, study = {}) {
  if (typeof project !== 'string' || !validProject.test(project)) throw Error('Invalid project');
  const derm = project === 'derm1m-review';
  const url = derm ? dashboard + 'derm1m-review/' : dashboard + '?project=' + project;
  const name = plainText(study.name, 120, derm ? 'Derm1M Review' : 'the project');
  const fields = study.approvalEmail?.templateId === 1 ? study.approvalEmail : {};
  const title = 'Welcome to ' + name + ' 🎉';
  const subject =
    name === 'the project' || study.privacy === 'private'
      ? 'Your DermLab project application was approved'
      : 'You’re approved for ' + name;
  const action = 'Go to project';
  const intro =
    'Your application was approved. ' +
    plainText(
      fields.welcome,
      240,
      derm
        ? 'Thank you for helping us improve the Derm1M dataset.'
        : 'Thank you for contributing to research at DermLab.',
    );
  const next = plainText(
    fields.instructions,
    360,
    derm ? 'If you haven’t finished the short tutorial yet, you’ll see it before your first review.' : '',
  );
  const instructions = 'Sign in with the account you used to apply.' + (next ? ' ' + next : '');
  const footer = 'You received this notice because you applied to a DermLab project.';
  return render({ subject, title, intro, instructions, url, action, footer });
}

export function rejectionMessage(project, notice) {
  if (typeof project !== 'string' || !validProject.test(project)) throw Error('Invalid project');
  const url = project === 'derm1m-review' ? dashboard + 'derm1m-review/' : dashboard + '?project=' + project;
  return render({ ...rejectionCopy(notice), url });
}

export function batchNotice(project, study, size) {
  if (typeof project !== 'string' || !validProject.test(project) || !Number.isSafeInteger(size) || size < 1)
    throw Error('Invalid release');
  const derm = project === 'derm1m-review';
  const url = derm ? dashboard + 'derm1m-review/' : dashboard + '?project=' + project;
  const name = plainText(study.name, 120, derm ? 'Derm1M Review' : 'your DermLab project');
  const count = size.toLocaleString('en-US') + (size === 1 ? ' new photo' : ' new photos');
  const model = {
    from: sender,
    subject:
      study.privacy === 'private' ? 'New photos are ready for review on DermLab' : 'New photos for ' + name,
    title: 'New photos are ready',
    intro: 'We’ve added ' + count + ' to ' + name + '.',
    instructions: 'Sign in to see what’s ready for you to review.',
    action: 'Go to project',
    url,
    footer:
      'You’re receiving this update because you’re a member, admin, or application reviewer for this project.',
  };
  return { model, message: render(model) };
}

// Template 5. The admin writes only the subject and plain-text paragraphs.
// Keep the same link policy as the application and release templates.
export function memberNotice(project, subject, body) {
  if (typeof project !== 'string' || !validProject.test(project) ||
      !plainText(subject, 120, '') || typeof body !== 'string' || body.length > 3000 ||
      !plainText(body.replaceAll('\n', ' '), 3000, '')) return null;
  const model = {
    from: sender,
    subject: subject.trim(),
    title: subject.trim(),
    intro: body.trim(),
    instructions: 'Sign in with the account you used to join the project.',
    action: 'Go to project',
    url: project === 'derm1m-review' ? dashboard + 'derm1m-review/' : dashboard + '?project=' + project,
    footer: 'You received this update because you’re a member of this DermLab project.',
  };
  return { model, message: render(model) };
}

export function approvedMember(record) {
  return record?.status === 'accepted' && !!record.decidedAt && !record.revokedAt;
}

export const day = 86_400_000;
export function mailCapacity(usage, time) {
  const recent = (usage?.reservations || []).filter((t) => t > time - 31 * day);
  const today = recent.filter((t) => t > time - day);
  return { recent, available: Math.max(0, Math.min(3000 - recent.length, 100 - today.length)) };
}

// Template 4 deliberately has no arguments. No sender, project name,
// conversation identifier or message content goes to the mail provider.
export function nudgeMessage() {
  return render({
    subject:'You have an unread message on DermLab',
    title:'A message is waiting for you',
    intro:'A DermLab project admin sent you a message.',
    instructions:'Sign in to DermLab to read it and reply.',
    url:'https://dermlab.ai/messages/',
    action:'Open messages',
    footer:'You received this reminder because a project admin asked us to notify you about an unread message.',
  });
}
