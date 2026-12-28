// This is one person's task history, independent of the active batch's progress.
export function showContributions(host, totals) {
  host.replaceChildren();
  host.hidden = !totals;
  if (!totals) return;
  const choices = [
    ['count', 'Your reviews'],
    ['yes', 'Yes'],
    ['no', 'No'],
    ['unsure', 'Unsure'],
  ];
  if (totals.exclude) choices.push(['exclude', 'Unreviewable']);
  host.setAttribute('aria-label', 'Your contributions');
  for (const [key, name] of choices) {
    const group = document.createElement('div');
    const value = document.createElement('strong');
    const label = document.createElement('span');
    group.dataset.choice = key;
    label.textContent = name;
    value.textContent = (totals[key] || 0).toLocaleString();
    group.append(label, value);
    host.append(group);
  }
}
