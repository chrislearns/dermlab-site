// Shared by the reviewer preview and the private sender. Never accept HTML,
// a recipient, a subject or a link from the reviewer.
export const reasonLimit = 600;
const unsafe = /[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|https?:|www\.|@|\b[\w-]+\.[a-z]{2,}\b/i;
export function validReason(reason) {
  return typeof reason === 'string' && reason.length <= reasonLimit && !unsafe.test(reason);
}
export function validRejection(notice) {
  return notice?.templateId === 3 && typeof notice.projectName === 'string' &&
    !!notice.projectName.trim() && notice.projectName.length <= 120 && validReason(notice.reason);
}
export function rejectionCopy(notice) {
  if (!validRejection(notice)) throw Error('Invalid decision email');
  const name = notice.projectName.trim();
  const project = unsafe.test(name) || name.includes('\n') ? 'this DermLab project' : name;
  return {
    subject: 'An update on your DermLab application',
    title: 'Your application to ' + project,
    intro: 'Thank you for applying. We’re unable to accept your application at this time.',
    reason: notice.reason.trim(),
    instructions: 'You’re welcome to apply again if you meet the project requirements and applications are open.',
    action: 'View project',
    footer: 'You received this notice because you applied to a DermLab project.',
  };
}
