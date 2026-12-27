export const types = {
  attending: 'Attending physician', resident: 'Resident physician',
  medical: 'Medical student', undergraduate: 'Undergraduate student', other: 'Other',
};
export const audience = p => (p.eligibleUserTypes || []).map(t => types[t]).join(' · ');
export const describe = q => q ? [types[q.type], q.other, q.email, q.year && 'Class of ' + q.year].filter(Boolean).join(' · ') : 'Profile update needed';
export const eligibleType = (p, q) => !!q && !!p.eligibleUserTypes?.includes(q.type);

export function typePicker(form) {
  const find = id => form.querySelector('#' + id);
  const type = find('userType'), email = find('institutionalEmail');
  const year = find('graduationYear'), other = find('otherType');
  for (const [key, label] of Object.entries(types)) type.add(new Option(label, key));
  year.min = new Date().getUTCFullYear();
  function field(input, active) {
    input.required = !!active;
    input.disabled = input.parentElement.hidden = !active;
  }
  function read() {
    const t = type.value;
    field(email, t && t !== 'other');
    field(other, t === 'other');
    field(year, ['resident','medical','undergraduate'].includes(t));
    const address = email.value.trim().toLowerCase();
    email.setCustomValidity(!email.disabled && address &&
      (!/^[^@\s]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(address) ||
       /@(gmail|googlemail|yahoo|hotmail|live|outlook|icloud|me|aol|proton|protonmail|msn)\.[a-z.]+$/.test(address))
      ? 'Use your university, hospital or other institutional email.' : '');
    other.setCustomValidity(!other.disabled && !other.value.trim() ? 'Describe your role.' : '');
    if (t === 'other') return { type: t, other: other.value.trim() };
    return { type: t, email: address, ...(year.disabled ? {} : { year: Number(year.value) }) };
  }
  return { read, load(q) {
    type.value = q?.type || '';
    email.value = q?.email || '';
    year.value = q?.year || '';
    other.value = q?.other || '';
    read();
  }};
}
