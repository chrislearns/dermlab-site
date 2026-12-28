import { parse, getCountries, getCountryCallingCode } from './libphonenumber.mjs?v=1';

function parsed(value, country) {
  if (typeof value !== 'string') return;
  const text = value.trim().replace(/^00(?=\d)/, '+');
  if (!text || text.length > 50) return;
  const number = parse(text, { defaultCountry: country || undefined, extract: false });
  if (number && !number.ext && /^\+[1-9]\d{3,14}$/.test(number.number) && number.isValid()) return number;
}

export const validPhone = value => !!value && parsed(value)?.number === value;
export const displayPhone = value => parsed(value)?.formatInternational() || '';

export function phoneField(form) {
  const country = form.querySelector('#phoneCountry');
  const input = form.querySelector('#phone');
  const countries = getCountries();
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const region = new Intl.Locale(navigator.language).region;
  const initial = countries.includes(region) ? region : 'US';
  countries.sort((a,b) => names.of(a).localeCompare(names.of(b), 'en'));
  for (const code of countries) {
    country.add(new Option(names.of(code) + '  +' + getCountryCallingCode(code), code, code === initial, code === initial));
  }
  country.add(new Option('International +', ''));
  function load(value) {
    const number = parsed(value);
    country.value = number ? number.country || '' : initial;
    input.value = number?.country ? number.formatNational() : value || '';
  }
  function read() {
    const text = input.value.trim();
    if (!text) return '';
    return parsed(text, country.value)?.number || null;
  }
  // A full international number wins over the default country, including after autofill.
  input.addEventListener('change', () => {
    const number = read();
    if (number) load(number);
  });
  return { read, load };
}
