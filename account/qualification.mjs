import { locationIssues } from './location.mjs?v=1';
import { validPhone } from './phone.mjs?v=1';
import { needsSpecialty, specialties, specialtyName } from './specialties.mjs?v=1';

const technicalRoles = {
  ai_researcher: 'AI Researcher',
  ai_engineer: 'AI Engineer',
  researcher: 'Researcher',
  data_scientist: 'Data Scientist',
  software_engineer: 'Software Engineer',
};
export const types = {
  attending: 'Attending physician',
  resident: 'Resident physician',
  medical: 'Medical student',
  undergraduate: 'Undergraduate student',
  ...technicalRoles,
  other: 'Other',
};
export const audience = (p) => (p.eligibleUserTypes || []).map((t) => types[t]).join(' · ');
const months = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(2000, i, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }),
);
const technical = (role) => Object.hasOwn(technicalRoles, role);
const requiresDate = (type) => ['resident', 'medical', 'undergraduate'].includes(type);

const institutional = (address) =>
  typeof address === 'string' &&
  address.length <= 254 &&
  /^[^@\s]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(address) &&
  !/@(gmail|googlemail|yahoo|hotmail|live|outlook|icloud|me|aol|proton|protonmail|msn)\.[a-z.]+$/.test(
    address,
  );
const text = (value, limit) => typeof value === 'string' && !!value.trim() && value.length <= limit;

function qualificationIssues(q) {
  const errors = {};
  if (!Object.hasOwn(types, q?.type)) return { userType: 'Choose your user type.' };
  if (q.type === 'other') {
    if (!text(q.other, 25)) errors.otherType = 'Describe your role in 25 characters or fewer.';
  } else if (technical(q.type)) {
    if (Object.keys(q).length !== 1) errors.userType = 'Confirm your role.';
  } else if (!institutional(q.email)) {
    errors.institutionalEmail = 'Enter your university, hospital or other institutional email.';
  }
  if (requiresDate(q.type)) {
    if (!Number.isInteger(q.month) || q.month < 1 || q.month > 12)
      errors.graduationMonth = 'Choose your graduation month.';
    const current = new Date().getUTCFullYear();
    if (!Number.isInteger(q.year) || q.year < current || q.year > 9999)
      errors.graduationYear = 'Enter a graduation year of ' + current + ' or later.';
  }
  return errors;
}

export function completeQualification(q) {
  return !Object.keys(qualificationIssues(q)).length;
}

export function profileIssues(profile) {
  const errors = {};
  if (!text(profile?.firstName, 80)) errors.firstName = 'Enter your first name.';
  if (!text(profile?.lastName, 80)) errors.lastName = 'Enter your last name.';
  if (!validPhone(profile?.phone)) errors.phone = profile?.phone === null || profile?.phone
    ? 'Check the country and number, including the area code.' : 'Enter your phone number.';
  Object.assign(errors, locationIssues(profile));
  if (!text(profile?.institution, 160)) errors.institution = 'Enter your institution.';
  // Historical application snapshots do not need to be resubmitted when a
  // new profile field is introduced. Check the current profile at sign-in.
  const q = profile?.qualification;
  Object.assign(errors, qualificationIssues(q));
  if (needsSpecialty(q?.type) && !specialtyName(q)) {
    if (q.specialty === 'Other') errors.specialtyOther = 'Enter your specialty in 100 characters or fewer.';
    else errors.specialty = 'Choose your specialty.';
  }
  return errors;
}

export function describe(q) {
  if (!q) return 'Profile update needed';
  const graduation =
    q.year && (q.month ? 'Graduating ' + months[q.month - 1] + ' ' + q.year : 'Class of ' + q.year);
  return [types[q.type], q.other, specialtyName(q), q.email, graduation].filter(Boolean).join(' · ');
}
export const eligibleType = (p, q) => completeQualification(q) && !!p.eligibleUserTypes?.includes(q.type);

export function typePicker(form) {
  const find = (id) => form.querySelector('#' + id);
  const type = find('userType'),
    email = find('institutionalEmail');
  const specialty = find('specialty');
  const custom = find('specialtyOther');
  for (const name of [...specialties, 'Other']) specialty.add(new Option(name, name));
  const independent = find('independent');
  const institution = find('institution');
  const year = find('graduationYear'),
    month = find('graduationMonth'),
    other = find('otherType');
  months.forEach((name, i) => month.add(new Option(name, String(i + 1))));
  for (const [key, label] of Object.entries(types)) type.add(new Option(label, key));
  year.min = new Date().getUTCFullYear();
  function field(input, active) {
    input.required = !!active;
    input.disabled = input.parentElement.hidden = !active;
  }
  function read() {
    const t = type.value;
    const optionalAffiliation = technical(t) || t === 'other';
    independent.parentElement.hidden = independent.disabled = !optionalAffiliation;
    if (!optionalAffiliation) independent.checked = false;
    field(institution, !independent.checked);
    field(email, t && !optionalAffiliation);
    field(other, t === 'other');
    field(specialty, needsSpecialty(t));
    field(custom, needsSpecialty(t) && specialty.value === 'Other');
    const graduating = requiresDate(t);
    find('graduation').hidden = !graduating;
    field(month, graduating);
    field(year, graduating);
    const address = email.value.trim().toLowerCase();
    if (technical(t)) return { type: t };
    if (t === 'other') return { type: t, other: other.value.trim() };
    return {
      type: t,
      email: address,
      ...(specialty.disabled ? {} : { specialty: specialty.value }),
      ...(custom.disabled ? {} : { specialtyOther: custom.value.trim() }),
      ...(year.disabled ? {} : { month: Number(month.value), year: Number(year.value) }),
    };
  }
  return {
    read,
    load(q, affiliation) {
      independent.checked = affiliation === 'Independent' && (technical(q?.type) || q?.type === 'other');
      institution.value = independent.checked ? '' : affiliation || '';
      type.value = q?.type || '';
      email.value = q?.email || '';
      month.value = q?.month || '';
      year.value = q?.year || '';
      other.value = q?.other || '';
      specialty.value = q?.specialty || '';
      custom.value = q?.specialtyOther || '';
      read();
    },
  };
}
