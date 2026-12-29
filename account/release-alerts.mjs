// Only privileged project screens receive counts. An admin in member view sees
// a single indicator on the Admin switch until they open the management view.
export function releaseAlerts(host, data, canRelease = true) {
  host.replaceChildren();
  host.hidden = !data?.alerts?.length;
  if (host.hidden) return;
  const add = (type, copy) => {
    const item = document.createElement(type);
    item.textContent = copy;
    host.append(item);
  };
  const percent = (n) => Math.floor((100 * n) / data.size) + '%';
  const ready = data.alerts.includes('ready');
  add(
    'strong',
    ready
      ? canRelease
        ? 'Ready for the next release'
        : 'All photos resolved'
      : data.alerts.includes('firstStage')
        ? 'Tier 1 is nearly finished'
        : 'First reviews are nearly finished',
  );
  if (data.alerts.includes('firstReview'))
    add(
      'span',
      percent(data.reviewed) +
        ' reviewed at least once · ' +
        (data.size - data.reviewed).toLocaleString() +
        ' untouched',
    );
  if (data.alerts.includes('firstStage'))
    add(
      'span',
      percent(data.throughFirst) +
        ' advanced or finalized · ' +
        (data.size - data.throughFirst).toLocaleString() +
        ' left in Tier 1',
    );
  if (!ready && canRelease) add('span', 'You can release more photos now. Unfinished photos will stay in review.');
  else if (canRelease) add('span', 'Review the next batch and confirm its release when ready.');
}

// A number is a live count of actionable cases. A dot signals release work.
export function reviewBadge(control, cases, release = false) {
  if (!control) return;
  control.querySelector('.review-badge')?.remove();
  control.toggleAttribute('data-release', !!release);
  const labels = [];
  if (Number.isInteger(cases) && cases > 0) {
    const badge = document.createElement('span');
    badge.className = 'review-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = cases > 99 ? '99+' : String(cases);
    control.append(badge);
    labels.push(cases.toLocaleString() + (cases === 1 ? ' photo needs admin review' : ' photos need admin review'));
  }
  if (release) labels.push('Batch release needs attention');
  for (const attr of ['aria-description', 'title']) {
    if (labels.length) control.setAttribute(attr, labels.join(', '));
    else control.removeAttribute(attr);
  }
}
