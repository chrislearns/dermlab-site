// Country of residence is independent of the phone's international calling code.
export const countries =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(
    ' ',
  );
export const states = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming',
  AS: 'American Samoa',
  GU: 'Guam',
  MP: 'Northern Mariana Islands',
  PR: 'Puerto Rico',
  VI: 'U.S. Virgin Islands',
};
const names = new Intl.DisplayNames(['en'], { type: 'region' });

export function locationIssues(profile) {
  const errors = {};
  if (!countries.includes(profile?.country)) errors.country = 'Choose your country.';
  if (profile?.country === 'US' && !Object.hasOwn(states, profile.state))
    errors.state = 'Choose your state or territory.';
  if (
    profile?.city != null &&
    (typeof profile.city !== 'string' || profile.city.length > 100 || /[\x00-\x1f\x7f]/.test(profile.city))
  )
    errors.city = 'Enter a city in 100 characters or fewer.';
  return errors;
}

export function locationLabel(person) {
  if (!countries.includes(person.country)) return '';
  const region = person.country === 'US' && Object.hasOwn(states, person.state) ? states[person.state] : '';
  return [person.city, region, names.of(person.country)].filter(Boolean).join(', ');
}

export function locationFields(form) {
  const country = form.querySelector('#country');
  const state = form.querySelector('#state');
  const city = form.querySelector('#city');
  const alphabetical = (a, b) => a[1].localeCompare(b[1], 'en');
  for (const [code, name] of countries.map((c) => [c, names.of(c)]).sort(alphabetical))
    country.add(new Option(name, code));
  for (const [code, name] of Object.entries(states).sort(alphabetical)) state.add(new Option(name, code));
  function sync() {
    const us = country.value === 'US';
    state.required = us;
    state.disabled = state.closest('label').hidden = !us;
    if (!us) state.value = '';
  }
  country.addEventListener('input', sync);
  country.addEventListener('change', sync);
  function load(person = {}) {
    country.value = countries.includes(person.country) ? person.country : '';
    state.value = Object.hasOwn(states, person.state) ? person.state : '';
    city.value = typeof person.city === 'string' ? person.city : '';
    sync();
  }
  function read() {
    return {
      country: country.value,
      ...(country.value === 'US' ? { state: state.value } : {}),
      ...(city.value.trim() ? { city: city.value.trim() } : {}),
    };
  }
  load();
  return { load, read };
}
