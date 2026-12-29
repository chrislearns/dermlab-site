import { inviteToken, projectPath, routeKey } from './project-routes.mjs?v=1';
const origin = 'https://dermlab-review-11533392174.us-central1.run.app';
export const inviteCode = () => inviteToken(routeKey());
  /^#project\/[a-z0-9-]+\/invite\/([A-Za-z0-9_-]{32})$/.exec(location.hash)?.[1];

function el(tag, text = '', style = '') {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = style;
  return n;
}
function button(label, run, style = 'text') {
  const b = el('button', label, style);
  b.type = 'button';
  b.onclick = run;
  return b;
}
let lastVisit;
export function invitation(project) {
  const code = inviteCode();
  if (!code) return null;
  if (lastVisit?.code === code && lastVisit.project === project) return lastVisit.promise;
  const promise = fetch(origin + '/project-invite', {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(6000),
    body: JSON.stringify({ project, code }),
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((result) => (result?.inviter ? { name: result.inviter, code } : null))
    .catch(() => null);
  lastVisit = { project, code, promise };
  return promise;
}

export function welcome(visit) {
  const box = el('div', '', 'invite-welcome');
  box.append(
    el('strong', visit.name + ' invited you'),
    el('p', 'Apply to join this project. Only project admins can see who referred you.'),
  );
  return box;
}

function modal(host, title, style = '') {
  const dialog = el('dialog', '', 'invite-dialog ' + style);
  dialog.setAttribute('aria-label', title);
  const close = button('Close', () => dialog.close(), 'contest-close');
  const heading = el('h2', title);
  dialog.append(close, heading);
  dialog.onclose = () => dialog.remove();
  host.append(dialog);
  dialog.showModal();
  return dialog;
}

export function inviteFriend(host, send, target) {
  const dialog = modal(host, 'Invite a friend');
  const status = el('p', 'Creating your link…');
  status.setAttribute('role', 'status');
  const slot = el('div', '', 'invite-link');
  dialog.append(
    el(
      'p',
      'Share your personal link to this project. Friends will see your first name and last initial. They’ll still need to apply.',
    ),
    slot,
    status,
  );
  async function load() {
    slot.replaceChildren();
    try {
      const { code } = await send({ action: 'friendLink' });
      if (!dialog.open || !dialog.isConnected) return;
      if (!/^[A-Za-z0-9_-]{32}$/.test(code)) throw Error();
      const url = 'https://dermlab.ai' + projectPath(target.project, { invite: code });
      const field = el('input');
      field.setAttribute('aria-label', 'Personal invite link');
      field.readOnly = true;
      field.value = url;
      field.onclick = () => field.select();
      const copy = button(
        'Copy link',
        async () => {
          try {
            await navigator.clipboard.writeText(url);
            copy.textContent = 'Copied';
            status.textContent = 'Link copied. Send it to a friend.';
          } catch {
            field.focus();
            field.select();
            status.textContent = 'Copy the selected link to share it.';
          }
        },
        'primary',
      );
      const actions = el('div', '', 'invite-actions');
      actions.append(copy);
      if (navigator.share)
        actions.append(
          button('Share', async () => {
            try {
              await navigator.share({ title: 'Join me on DermLab', url });
            } catch (error) {
              if (error.name !== 'AbortError') status.textContent = 'Copy the link to share it.';
            }
          }),
        );
      status.textContent = 'Project admins can see link opens and who applies through your link.';
      slot.append(field, actions);
    } catch {
      status.textContent = 'This invite link is unavailable. Check that applications are open.';
      slot.append(button('Try again', load));
    }
  }
  load();
}

export function pendingHelp(host, points, invite, rate, penalty, unsureRate = rate) {
  const special = unsureRate !== rate;
  const units = n => n.toLocaleString() + (n === 1 ? ' point' : ' points');
  const credit = special ? 'Late votes use the rate for their answer. ' : 'Unsure and late votes count too. ';
  const dialog = modal(host, 'How do I get these points?', 'point-help');
  dialog.append(
    el('strong', '+' + points.toLocaleString() + ' pending', 'pending-total'),
    el(
      'p',
      special
        ? 'This estimate uses ' + units(rate) + ' per eligible Yes or No and ' + units(unsureRate) + ' per Unsure.'
        : 'This competition awards ' + units(rate) + ' per eligible photo. Your pending total is an estimate at this rate.',
    ),
    el(
      'p',
      'Another reviewer’s Yes or No can help finalize a photo. You earn points at the rate of the competition running when the decision becomes final.',
    ),
    el(
      'p',
      penalty
        ? credit + 'A finalized same-tier overturn earns no credit and deducts ' +
          penalty.toLocaleString() + ' points. A higher-tier change alone carries no penalty.'
        : credit + 'You lose the points for a photo if you undo your vote or reviewers at the same stage overturn it.',
    ),
    button(
      'Invite a friend',
      () => {
        dialog.close();
        invite();
      },
      'primary',
    ),
  );
}

export function inviteReport(host, send) {
  const dialog = modal(host, 'Project invites', 'invite-report');
  const list = el('div');
  const status = el('p');
  status.setAttribute('role', 'status');
  let cursor;
  const more = button('Load more links', load);
  dialog.append(
    el(
      'p',
      'Open a name to see who applied. Opens include repeat visits. Visitors stay anonymous until they apply.',
    ),
    list,
    status,
    more,
  );
  function row(record) {
    const line = el('details');
    const summary = el('summary');
    const counts = el('small');
    summary.append(el('strong', record.name), counts);
    const people = el('ul');
    const next = button('More applicants', async () => {
      next.disabled = true;
      try {
        const result = await send({ action: 'referralReport', inviter: record.id, after: record.next });
        record.applicants.push(...result.rows[0].applicants);
        record.next = result.rows[0].next;
        paint();
      } catch {
        next.textContent = 'Retry applicants';
      } finally {
        next.disabled = false;
      }
    });
    const labels = {
      accepted: 'Approved',
      pending: 'Applied',
      rejected: 'Declined',
      revoked: 'Membership ended',
    };
    function paint() {
      const total = record.applicants.length,
        approved = record.applicants.filter((p) => p.status === 'accepted').length;
      const suffix = record.next ? '+' : '';
      counts.textContent = [
        record.opens.toLocaleString() + ' opens',
        total + suffix + ' applied',
        approved + suffix + ' approved',
      ].join(' · ');
      people.replaceChildren();
      for (const person of record.applicants) {
        const li = el('li');
        li.append(el('span', person.name), el('small', labels[person.status] || 'Applied'));
        people.append(li);
      }
      if (!total) people.append(el('li', 'No applications yet.'));
      next.hidden = !record.next;
    }
    line.append(summary, people, next);
    paint();
    return line;
  }
  async function load() {
    more.hidden = true;
    status.textContent = 'Loading invites…';
    try {
      const result = await send({ action: 'referralReport', after: cursor });
      if (!dialog.open) return;
      for (const entry of result.rows) list.append(row(entry));
      cursor = result.next;
      more.hidden = !cursor;
      status.textContent = list.childElementCount ? '' : 'No invite links created yet.';
    } catch {
      status.textContent = 'Could not load invites.';
      more.textContent = 'Try again';
      more.hidden = false;
    }
  }
  load();
}
