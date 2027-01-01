// Keep names out of the normal inbox and thread payloads. Each open asks
// the server to check the current permission and conversation membership.
export function peopleDetails(dialog, api) {
  let active, pending, dismiss;
  function close() {
    clearTimeout(pending);
    clearTimeout(dismiss);
    active?.controller.abort();
    active = null;
  }
  function leave(event) {
    if (event.pointerType === 'touch') return;
    clearTimeout(pending);
    clearTimeout(dismiss);
    dismiss = setTimeout(close, 240);
  }

  function bind(trigger, {project, peer, id, group, announcement}, entry, kind, area = trigger) {
    const summary = trigger.tagName === 'SUMMARY';
    const title = kind === 'heart' ? 'Hearted by' : 'Read by';
    if (!summary) {
      trigger.type = 'button';
      trigger.setAttribute('aria-expanded', 'false');
    }
    function show() {
      clearTimeout(pending);
      clearTimeout(dismiss);
      if (trigger.hidden || !trigger.isConnected || !dialog.open || active?.trigger === trigger) return;
      close();
      const controller = new AbortController();
      const {signal} = controller;
      active = {trigger, controller};
      const panel = document.createElement('div');
      panel.className = 'dm-names';
      panel.id = 'dm-names';
      panel.setAttribute('popover', 'manual');
      panel.dataset.kind = kind;
      panel.innerHTML = '<strong></strong><ul></ul><div role="status"></div><button type="button" class="dm-action" hidden>More readers</button>';
      const [heading, names, status, more] = panel.children;
      heading.textContent = title;
      dialog.append(panel);
      panel.showPopover?.();
      trigger.setAttribute('aria-describedby', panel.id);
      if (!summary) trigger.setAttribute('aria-expanded', 'true');

      const rect = area.getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      const below = innerHeight - rect.bottom >= Math.min(296, rect.top);
      panel.style.maxHeight = Math.min(280, (below ? innerHeight - rect.bottom : rect.top) - 16) + 'px';
      panel.style.left = Math.max(bounds.left + 8, Math.min(bounds.right - panel.offsetWidth - 8,
        rect.left + (rect.width - panel.offsetWidth) / 2)) + 'px';
      panel.style[below ? 'top' : 'bottom'] = (below ? rect.bottom : innerHeight - rect.top) + 4 + 'px';

      const observer = new MutationObserver(() => {
        if (!trigger.isConnected || trigger.hidden) close();
      });
      observer.observe(dialog, {childList:true, subtree:true});
      signal.onabort = () => {
        observer.disconnect();
        trigger.removeAttribute('aria-describedby');
        if (!summary) trigger.setAttribute('aria-expanded', 'false');
        panel.remove();
      };
      panel.onpointerenter = () => clearTimeout(dismiss);
      panel.onpointerleave = leave;
      const outside = event => {
        if (!area.contains(event.target) && !panel.contains(event.target)) close();
      };
      for (const type of ['pointerdown','focusin']) document.addEventListener(type, outside, {signal, capture:true});
      window.addEventListener('scroll', outside, {signal, capture:true});
      window.addEventListener('resize', close, {signal});
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (panel.contains(document.activeElement)) trigger.focus({preventScroll:true});
          close();
        } else if (event.key === 'Tab' && !event.shiftKey && event.target === trigger && !more.hidden) {
          event.preventDefault();
          more.focus();
        }
      }, {signal, capture:true});

      async function load(after) {
        status.textContent = 'Loading…';
        more.disabled = true;
        try {
          const result = announcement ? await api('announcementReaders', {project, id, after})
            : group ? await api('groupMessagePeople', {project, id, entry, kind})
            : await api('messagePeople', {project, peer, entry, kind});
          if (signal.aborted || !trigger.isConnected) return;
          for (const name of result.people ?? result.readers.map(reader => reader.name)) {
            const row = document.createElement('li');
            row.textContent = name;
            names.append(row);
          }
          const count = result.unavailableCount;
          status.textContent = count ? count + (count === 1 ? ' name unavailable' : ' names unavailable')
            : names.childElementCount ? '' : 'No names to show.';
          more.hidden = !result.next;
          more.disabled = false;
          more.textContent = 'More readers';
          more.onclick = () => load(result.next);
        } catch {
          if (signal.aborted) return;
          status.textContent = 'Couldn’t load names.';
          more.hidden = false;
          more.disabled = false;
          more.textContent = 'Retry';
          more.onclick = () => load(after);
        }
      }
      load();
    }

    area.onpointerenter = event => {
      if (event.pointerType === 'touch' || trigger.hidden) return;
      clearTimeout(dismiss);
      clearTimeout(pending);
      pending = setTimeout(show, 160);
    };
    area.onpointerleave = leave;
    trigger.onclick = () => {
      if (summary || active?.trigger === trigger) close();
      else show();
    };
    if (!summary) trigger.onfocus = () => {
      if (trigger.matches(':focus-visible')) show();
    };
  }
  return {bind, close};
}
