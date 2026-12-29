const alphabet = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const calendar = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

export function acceptanceLabel(joinedAt) {
  return Number.isFinite(joinedAt) ? 'Accepted ' + calendar.format(joinedAt) : 'Acceptance date unavailable';
}

export function memberOrder(label, { activity = false, site = false, initial } = {}) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', label);
  if (activity) select.add(new Option('Recently active', 'recent'));
  for (const [key, name] of [['name', 'First name'], ['surname', 'Last name']]) {
    select.add(new Option(name + ' (A–Z)', key));
    if (!site) select.add(new Option(name + ' (Z–A)', key + '-desc'));
  }
  if (site) select.add(new Option('Location (A–Z)', 'location'));
  else {
    select.add(new Option('Accepted (newest first)', 'newest'));
    select.add(new Option('Accepted (oldest first)', 'oldest'));
  }
  if (initial) select.value = initial;
  return select;
}

export function compareMembers(order) {
  const lastFirst = order === 'surname' || order === 'surname-desc';
  const direction = order.endsWith('-desc') ? -1 : 1;
  return (a, b) => {
    if (order === 'newest' || order === 'oldest') {
      // Undated legacy approvals belong at the bottom in either direction.
      const hasA = Number.isFinite(a.joinedAt);
      const hasB = Number.isFinite(b.joinedAt);
      if (hasA !== hasB) return hasA ? -1 : 1;
      if (hasA && a.joinedAt !== b.joinedAt)
        return order === 'newest' ? b.joinedAt - a.joinedAt : a.joinedAt - b.joinedAt;
    }
    if (order === 'recent' && a.active !== b.active) return b.active - a.active;
    if (order === 'location') {
      const delta = Number(!a.region) - Number(!b.region) || alphabet.compare(a.region, b.region);
      if (delta) return delta;
    }
    const first = alphabet.compare(a.firstName || '', b.firstName || '');
    const last = alphabet.compare(a.lastName || '', b.lastName || '');
    return direction * (lastFirst ? last || first : first || last) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  };
}
