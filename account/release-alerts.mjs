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
