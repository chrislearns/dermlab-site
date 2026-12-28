const get = (id) => document.getElementById(id);
const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/profile-photo';
const palettes = [
  ['#492a21', '#ffd8c4'],
  ['#243c39', '#c0f3e6'],
  ['#322f4a', '#dfd8ff'],
  ['#463626', '#ffdfae'],
  ['#29384b', '#cde3ff'],
];
const accepted = ['image/jpeg', 'image/png', 'image/webp'];
const initials = (person, email) =>
  [person?.firstName, person?.lastName]
    .map((name) => Array.from(name?.trim() || '')[0] || '')
    .join('')
    .toUpperCase() ||
  email?.charAt(0)?.toUpperCase() ||
  '';

function show(node, url) {
  if (url) {
    if (node.getAttribute('src') !== url) node.src = url;
  } else node.removeAttribute('src');
  node.hidden = !url;
}

export function profilePhoto({ read, refresh }) {
  const file = get('photo-file');
  const preview = get('photo-preview');
  const face = get('account-face');
  const picker = get('photo-picker');
  const choose = get('choose-photo');
  const remove = get('remove-photo');
  const undo = get('undo-photo');
  const original = get('original-photo');
  const retry = get('retry-photo');
  const note = get('photo-notice');
  let user, session, version, thumb, local, draft;
  let loading = false,
    preparing = false,
    busy = false,
    unavailable = false,
    reading = false,
    sequence = 0;
  function status(text = '', error = false) {
    note.textContent = text;
    note.toggleAttribute('data-error', error);
  }
  function paint() {
    const url = draft === undefined ? thumb : local;
    show(preview, url);
    show(get('account-thumbnail'), thumb);
    get('initials').hidden = !!url;
    document.querySelector('.photo-title').textContent =
      url || version ? 'Profile photo' : 'Add a profile photo';
    choose.textContent = url ? 'Change photo' : 'Upload photo';
    remove.hidden = !url;
    undo.hidden = !version || draft === undefined;
    original.hidden = !version || draft !== undefined;
    retry.hidden = !unavailable;
    picker.disabled =
      choose.disabled =
      file.disabled =
      remove.disabled =
      undo.disabled =
        busy || preparing || loading || unavailable;
    original.disabled = busy || reading;
    retry.disabled = busy || loading;
  }
  function clearDraft() {
    sequence++;
    if (local) URL.revokeObjectURL(local);
    local = undefined;
    draft = undefined;
    file.value = '';
    preparing = false;
    if (!unavailable) status();
    paint();
  }
  async function load() {
    const active = session;
    loading = true;
    unavailable = false;
    status();
    paint();
    try {
      const doc = await read(user);
      if (active !== session) return;
      const data = doc.data();
      version = data?.version;
      thumb = data ? 'data:image/webp;base64,' + data.thumbnail.toBase64() : undefined;
    } catch {
      if (active !== session) return;
      unavailable = true;
      status('Your photo could not be loaded. Retry to manage it.', true);
    } finally {
      if (active === session) {
        loading = false;
        paint();
      }
    }
  }
  function bind(next, existing = false) {
    session?.abort();
    session = new AbortController();
    user = next;
    loading = unavailable = busy = reading = false;
    version = thumb = undefined;
    clearDraft();
    face.dataset.initials = '';
    get('initials').textContent = '';
    let index = 0;
    for (const letter of user?.uid || '') index = (index * 31 + letter.codePointAt(0)) >>> 0;
    const [base, ink] = palettes[index % palettes.length];
    for (const icon of [face, get('profile-face')]) {
      icon.style.setProperty('--face', base);
      icon.style.setProperty('--letters', ink);
    }
    if (next && existing) void load();
  }
  function identify(values, stored) {
    get('initials').textContent = initials(values, user?.email);
    face.dataset.initials = initials(stored, user?.email);
  }
  const changed = () => draft !== undefined;
  picker.onclick = choose.onclick = () => file.click();
  retry.onclick = load;
  undo.onclick = () => {
    clearDraft();
    refresh();
  };
  remove.onclick = () => {
    clearDraft();
    if (version) {
      draft = null;
      status('Save changes to remove your photo and the original.');
    }
    paint();
    refresh();
  };
  file.onchange = async () => {
    const next = file.files?.[0];
    file.value = '';
    if (!next || busy || loading || unavailable || !user) return;
    const ticket = ++sequence;
    let url;
    preparing = true;
    paint();
    refresh();
    try {
      if (!accepted.includes(next.type) || !next.size || next.size > 10 * 1024 * 1024) throw Error();
      const bytes = new Uint8Array(await next.slice(0, 12).arrayBuffer());
      const starts = (offset, seq) => seq.every((value, index) => bytes[offset + index] === value);
      const type = starts(0, [255, 216, 255])
        ? 'image/jpeg'
        : starts(0, [137, 80, 78, 71, 13, 10, 26, 10])
          ? 'image/png'
          : starts(0, [82, 73, 70, 70]) && starts(8, [87, 69, 66, 80])
            ? 'image/webp'
            : '';
      if (type !== next.type || ticket !== sequence) throw Error();
      const image = new Image();
      url = URL.createObjectURL(next);
      image.src = url;
      await image.decode();
      if (ticket !== sequence) return;
      if (image.naturalWidth * image.naturalHeight > 50000000) throw Error();
      if (local) URL.revokeObjectURL(local);
      local = url;
      url = undefined;
      draft = next;
      status('We’ll save the original and create a thumbnail.');
    } catch {
      if (ticket === sequence) status('Choose a valid JPG, PNG or WebP up to 10 MB and 50 megapixels.', true);
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (ticket === sequence) {
        preparing = false;
        paint();
        refresh();
      }
    }
  };
  async function request(method, body) {
    const active = session;
    const token = await user.getIdToken();
    active.signal.throwIfAborted();
    const response = await fetch(endpoint, {
      method,
      body,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([active.signal, AbortSignal.timeout(75000)]),
      headers: {
        Authorization: 'Bearer ' + token,
        'X-Profile-Version': version || 'none',
        ...(body ? { 'Content-Type': body.type } : {}),
      },
    });
    if (!response.ok) throw Object.assign(Error(), { status: response.status });
    return response;
  }
  original.onclick = async () => {
    const active = session;
    reading = true;
    paint();
    status();
    try {
      const data = await (await request('GET')).blob();
      if (active !== session) return;
      if (!accepted.includes(data.type)) throw Error();
      const link = document.createElement('a');
      link.download = 'profile.' + data.type.split('/')[1];
      link.href = URL.createObjectURL(data);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      if (active === session) status('Could not download your original. Refresh and try again.', true);
    } finally {
      if (active === session) {
        reading = false;
        paint();
      }
    }
  };
  async function save() {
    if (!changed()) return;
    const active = session;
    status(draft ? 'Uploading photo…' : 'Removing photo…');
    try {
      const result = await (await request(draft ? 'POST' : 'DELETE', draft || undefined)).json();
      active.signal.throwIfAborted();
      if (draft && !(result.version && result.thumbnail)) throw Error();
      version = result.version;
      thumb = result.thumbnail ? 'data:image/webp;base64,' + result.thumbnail : undefined;
      clearDraft();
    } catch (e) {
      if (active === session)
        status(
          e.status === 409
            ? 'Your photo changed elsewhere. Reload the page to see it.'
            : [413, 415, 422].includes(e.status)
              ? 'Choose a single JPG, PNG or WebP up to 10 MB and 50 megapixels.'
              : 'Photo changes weren’t confirmed. Try saving again or reload to check your photo.',
          true,
        );
      throw e;
    }
  }
  return {
    bind,
    identify,
    save,
    clearDraft,
    changed,
    get preparing() {
      return preparing;
    },
    setBusy(value) {
      busy = value;
      paint();
    },
  };
}
