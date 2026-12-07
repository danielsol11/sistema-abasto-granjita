const bindings = new WeakMap();
const MOBILE_QUERY = '(max-width: 980px)';

/** Independent desktop/mobile state keeps viewport changes from trapping a drawer. */
export function createNavigationState(mobile = false) {
  let narrow = Boolean(mobile), desktopOpen = true, mobileOpen = false;
  const getState = () => ({ mobile:narrow, open:narrow ? mobileOpen : desktopOpen, desktopOpen, mobileOpen });
  return {
    getState,
    setMobile(value) { const next = Boolean(value); if (next !== narrow) { narrow = next; mobileOpen = false; } return getState(); },
    setOpen(value) { if (narrow) mobileOpen = Boolean(value); else desktopOpen = Boolean(value); return getState(); },
    toggle() { if (narrow) mobileOpen = !mobileOpen; else desktopOpen = !desktopOpen; return getState(); },
    closeMobile() { mobileOpen = false; return getState(); },
  };
}

/** Bind once. Route refreshes should call closeMobile(), not modify body classes. */
export function bindNavigation({ button, sidebar, onNavigate } = {}) {
  const doc = button?.ownerDocument || sidebar?.ownerDocument || globalThis.document;
  button ||= doc?.getElementById('mobileMenu');
  sidebar ||= doc?.getElementById('sidebar');
  if (!doc || !button || !sidebar) throw new TypeError('No se encontró el control de navegación.');
  if (bindings.has(button)) return bindings.get(button);
  const win = doc.defaultView || globalThis.window;
  if (!win) throw new TypeError('La navegación necesita una ventana del navegador.');
  const media = typeof win.matchMedia === 'function' ? win.matchMedia(MOBILE_QUERY) : null;
  const isMobile = () => media ? media.matches : win.innerWidth <= 980;
  const model = createNavigationState(isMobile());
  const body = doc.body;
  let destroyed = false;
  let overlay = doc.querySelector('.sidebar-overlay');
  const ownsOverlay = !overlay;
  if (!overlay) {
    overlay = doc.createElement('button');
    overlay.type = 'button';
    overlay.className = 'sidebar-overlay';
    overlay.setAttribute('aria-label', 'Cerrar navegación');
    overlay.tabIndex = -1;
    overlay.hidden = true;
    sidebar.insertAdjacentElement('afterend', overlay);
  }
  if (!sidebar.id) sidebar.id = 'sidebar';
  button.setAttribute('aria-controls', sidebar.id);
  button.setAttribute('type', 'button');
  body.classList.remove('nav-open');
  sidebar.classList.remove('open', 'is-open');

  const render = () => {
    const state = model.getState();
    body.classList.toggle('sidebar-open', state.mobile && state.open);
    body.classList.toggle('sidebar-collapsed', !state.desktopOpen);
    overlay.hidden = !(state.mobile && state.open);
    button.setAttribute('aria-expanded', String(state.open));
    button.setAttribute('aria-label', state.open ? 'Ocultar navegación' : 'Mostrar navegación');
    sidebar.setAttribute('aria-hidden', String(!state.open));
    sidebar.inert = !state.open;
    return state;
  };
  const focusAfterClose = (restoreFocus, wasInside) => {
    if (restoreFocus) button.focus({ preventScroll:true });
    else if (wasInside) (doc.getElementById('workspace') || button).focus({ preventScroll:true });
  };
  const closeMobile = ({ restoreFocus = false } = {}) => {
    if (destroyed) return model.getState();
    model.setMobile(isMobile());
    const previous = model.getState(), wasInside = sidebar.contains(doc.activeElement);
    model.closeMobile();
    const state = render();
    if (previous.mobile && previous.open) focusAfterClose(restoreFocus, wasInside);
    return state;
  };
  const close = ({ restoreFocus = true } = {}) => {
    if (destroyed) return model.getState();
    model.setMobile(isMobile());
    const wasInside = sidebar.contains(doc.activeElement), wasOpen = model.getState().open;
    model.setOpen(false);
    const state = render();
    if (wasOpen) focusAfterClose(restoreFocus, wasInside);
    return state;
  };
  const open = () => { if (!destroyed) { model.setMobile(isMobile()); model.setOpen(true); return render(); } return model.getState(); };
  const toggle = () => { if (!destroyed) { model.setMobile(isMobile()); model.toggle(); return render(); } return model.getState(); };
  const sync = () => {
    if (destroyed) return model.getState();
    const previous = model.getState(), wasInside = sidebar.contains(doc.activeElement);
    model.setMobile(isMobile());
    const state = render();
    if (previous.mobile !== state.mobile && !state.open && wasInside) button.focus({ preventScroll:true });
    return state;
  };
  const onToggle = () => toggle();
  const onOverlay = () => closeMobile({ restoreFocus:true });
  const onOutside = event => {
    const state = model.getState();
    if (!state.mobile || !state.open || sidebar.contains(event.target) || button.contains(event.target)) return;
    closeMobile({ restoreFocus:false });
  };
  const onSidebarClick = event => {
    const link = event.target.closest?.('a[href]');
    if (!link || !sidebar.contains(link)) return;
    closeMobile({ restoreFocus:false });
    if (typeof onNavigate === 'function') onNavigate(link, event);
  };
  const onKeydown = event => {
    const state = model.getState();
    if (!state.mobile || !state.open || event.defaultPrevented || doc.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') { event.preventDefault(); closeMobile({ restoreFocus:true }); return; }
    if (event.key !== 'Tab') return;
    const inside = [...sidebar.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
      .filter(element => !element.closest('[hidden]') && win.getComputedStyle(element).visibility !== 'hidden');
    const focusable = [button, ...inside.filter(element => element !== button)];
    const index = focusable.indexOf(doc.activeElement);
    const next = index < 0 ? (event.shiftKey ? focusable.length - 1 : 0) : (index + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
    event.preventDefault();
    focusable[next].focus({ preventScroll:true });
  };
  button.addEventListener('click', onToggle);
  overlay.addEventListener('click', onOverlay);
  sidebar.addEventListener('click', onSidebarClick);
  doc.addEventListener('click', onOutside);
  doc.addEventListener('keydown', onKeydown);
  if (media?.addEventListener) media.addEventListener('change', sync);
  else if (media?.addListener) media.addListener(sync);
  else win.addEventListener('resize', sync);
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    button.removeEventListener('click', onToggle);
    overlay.removeEventListener('click', onOverlay);
    sidebar.removeEventListener('click', onSidebarClick);
    doc.removeEventListener('click', onOutside);
    doc.removeEventListener('keydown', onKeydown);
    if (media?.removeEventListener) media.removeEventListener('change', sync);
    else if (media?.removeListener) media.removeListener(sync);
    else win.removeEventListener('resize', sync);
    if (ownsOverlay) overlay.remove(); else overlay.hidden = true;
    body.classList.remove('sidebar-open', 'sidebar-collapsed');
    sidebar.inert = false;
    sidebar.removeAttribute('aria-hidden');
    button.setAttribute('aria-expanded', String(!isMobile()));
    button.setAttribute('aria-label', isMobile() ? 'Mostrar navegación' : 'Ocultar navegación');
    bindings.delete(button);
  };
  const api = { toggle, open, close, closeMobile, sync, destroy, getState:model.getState };
  bindings.set(button, api);
  render();
  return api;
}
