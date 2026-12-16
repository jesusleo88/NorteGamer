/* Mejora progresiva: todo funciona sin JS; esto agrega comodidad. */
(function () {
  'use strict';
  document.documentElement.classList.add('js');
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  // Menú lateral (celulares)
  const sidebar = $('.sidebar'); const scrim = $('.scrim');
  $$('[data-menu]').forEach((b) => b.addEventListener('click', () => { sidebar.classList.toggle('open'); scrim.classList.toggle('show'); }));
  if (scrim) scrim.addEventListener('click', () => { sidebar.classList.remove('open'); scrim.classList.remove('show'); });

  // Pestañas con hash
  const tabs = $$('.tabs a[data-tab]');
  if (tabs.length) {
    const show = (id) => {
      if (!$('#' + CSS.escape(id) + '.tab-pane')) id = tabs[0].dataset.tab;
      tabs.forEach((t) => t.classList.toggle('on', t.dataset.tab === id));
      $$('.tab-pane').forEach((p) => p.classList.toggle('on', p.id === id));
    };
    tabs.forEach((t) => t.addEventListener('click', (e) => { e.preventDefault(); history.replaceState(null, '', '#' + t.dataset.tab); show(t.dataset.tab); }));
    show((location.hash || '').slice(1) || tabs[0].dataset.tab);
    window.addEventListener('hashchange', () => show(location.hash.slice(1)));
  }

  // Confirmaciones
  document.addEventListener('submit', (e) => {
    const f = e.target; const msg = f.dataset.confirm || (e.submitter && e.submitter.dataset.confirm);
    if (msg && !window.confirm(msg)) { e.preventDefault(); return; }
    if (f.dataset.busy !== 'off') setTimeout(() => { if (e.defaultPrevented) return; $$('button[type=submit]', f).forEach((b) => { b.disabled = true; }); }, 0);
  });
  // Restaura botones si el usuario vuelve atrás
  window.addEventListener('pageshow', () => $$('button[type=submit]').forEach((b) => { b.disabled = false; }));

  // Filas dinámicas (presupuesto, inventario)
  $$('[data-rows]').forEach((wrap) => {
    const tpl = $('template', wrap); const list = $('.rows', wrap);
    let n = $$('.row-item', list).length + 100;
    $$('[data-add-row]', wrap).forEach((btn) => btn.addEventListener('click', () => {
      const html = tpl.innerHTML.replace(/__i__/g, String(n++));
      list.insertAdjacentHTML('beforeend', html);
      const last = list.lastElementChild; const inp = $('input,select', last); if (inp) inp.focus();
      wrap.dispatchEvent(new Event('input', { bubbles: true }));
    }));
    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-remove-row]');
      if (b) { const item = b.closest('.row-item'); if ($$('.row-item', list).length > 1) item.remove(); else $$('input', item).forEach((i) => { i.value = ''; }); wrap.dispatchEvent(new Event('input', { bubbles: true })); }
    });
  });

  // Totales del presupuesto en vivo
  const parseMoney = (v) => { let s = String(v || '').trim().replace(/\s|\$/g, ''); if (!s) return 0; if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); else if (!/^\d+\.\d{1,2}$/.test(s)) s = s.replace(/\./g, ''); const n = parseFloat(s); return isNaN(n) ? 0 : n; };
  const ars = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
  $$('form[data-quote]').forEach((form) => {
    const calc = () => {
      let sub = 0;
      $$('.row-item', form).forEach((r) => { const q = parseFloat(String(($('[name$="[quantity]"]', r) || {}).value || '1').replace(',', '.')) || 0; const u = parseMoney(($('[name$="[unit_price]"]', r) || {}).value); sub += q * u; });
      const disc = parseMoney(($('[name=discount]', form) || {}).value);
      $('[data-subtotal]', form).textContent = ars.format(sub);
      $('[data-total]', form).textContent = ars.format(Math.max(0, sub - disc));
    };
    form.addEventListener('input', calc); calc();
  });

  // Lista de archivos seleccionados + arrastrar y soltar
  $$('.dropzone').forEach((dz) => {
    const input = $('input[type=file]', dz); const list = $('.file-list', dz);
    const render = () => { list.innerHTML = ''; Array.from(input.files || []).forEach((f) => { const li = document.createElement('li'); li.textContent = `${f.name} · ${(f.size / 1048576).toFixed(1)} MB`; list.appendChild(li); }); };
    input.addEventListener('change', render);
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
    dz.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) { input.files = e.dataTransfer.files; render(); } });
  });

  // Mostrar/ocultar bloques dependientes (data-toggle-target)
  $$('[data-toggle]').forEach((el) => {
    const target = $(el.dataset.toggle);
    const sync = () => { const on = el.type === 'checkbox' ? el.checked : (el.type === 'radio' ? $$(`[name="${el.name}"]`).find((r) => r.checked)?.value === el.dataset.when : el.value === el.dataset.when); target.classList.toggle('hidden', !on); };
    (el.type === 'radio' ? $$(`[name="${el.name}"]`) : [el]).forEach((x) => x.addEventListener('change', sync)); sync();
  });

  // Barras de indicadores
  $$('[data-width]').forEach((b) => requestAnimationFrame(() => { b.style.width = Math.min(100, parseFloat(b.dataset.width) || 0) + '%'; }));

  // Copiar al portapapeles
  $$('[data-copy]').forEach((b) => b.addEventListener('click', () => { navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy).then(() => { const t = b.textContent; b.textContent = 'Copiado ✓'; setTimeout(() => { b.textContent = t; }, 1500); }); }));

  // ── Tienda (Etapa 2) ──
  $$('[data-autosubmit]').forEach((el) => el.addEventListener('change', () => el.form.submit()));
  if (window.matchMedia('(max-width: 979px)').matches) $$('details[data-collapse-mobile]').forEach((d) => d.removeAttribute('open'));

  // Galería de la ficha de producto
  $$('[data-gallery]').forEach((g) => {
    const main = $('[data-main]', g);
    $$('[data-src]', g).forEach((b) => b.addEventListener('click', () => { main.src = b.dataset.src; $$('[data-src]', g).forEach((x) => x.classList.toggle('on', x === b)); }));
  });

  // Calculadoras en vivo (consignación, PC armada, venta): data-calc="tipo"
  const money = (n) => ars.format(n);
  const num = (el) => (el ? parseMoney(el.value) : 0);
  $$('[data-calc="consignacion"]').forEach((form) => {
    const out = $('[data-calc-out]', form); if (!out) return;
    const run = () => {
      const list = num($('[name=list_price]', form)); const agreed = num($('[name=agreed_price]', form));
      const type = ($('[name=commission_type]', form) || {}).value;
      let com = 0;
      if (type === 'fijo') com = Math.min(num($('[name=commission_fixed]', form)), list);
      else { const r = parseFloat(String(($('[name=commission_rate]', form) || {}).value || '').replace(',', '.')) || 0; com = Math.round(list * r) / 100; }
      out.innerHTML = list ? `<div><span>Venta al precio publicado</span><b>${money(list)}</b></div><div><span>Comisión del negocio</span><b>${money(com)}</b></div><div class="total"><span>Para el propietario</span><b>${money(list - com)}</b></div>${agreed && list < agreed ? '<div class="neg"><span>El precio de publicación es menor que el mínimo acordado</span></div>' : ''}` : '<div class="muted">Completá los importes para ver el reparto.</div>';
    };
    form.addEventListener('input', run); form.addEventListener('change', run); run();
  });
  $$('[data-calc="armado"]').forEach((form) => {
    const out = $('[data-calc-out]', form);
    const run = () => {
      let parts = 0;
      $$('.row-item', form).forEach((r) => {
        const sel = $('select[name$="[product_id]"]', r); const opt = sel && sel.selectedOptions[0];
        const qty = parseInt(($('[name$="[quantity]"]', r) || {}).value || '1', 10) || 1;
        if (opt && opt.value) parts += (parseFloat(opt.dataset.cost || '0') / 100) * (opt.dataset.unique === '1' ? 1 : qty);
        else parts += num($('[name$="[cost]"]', r)) * qty;
      });
      const labor = num($('[name=labor]', form)); const other = num($('[name=other_costs]', form)); const price = num($('[name=price]', form));
      const cost = parts + labor + other; const profit = price - cost;
      out.innerHTML = `<div><span>Componentes</span><b>${money(parts)}</b></div><div><span>Mano de obra</span><b>${money(labor)}</b></div><div><span>Otros costos</span><b>${money(other)}</b></div><div class="total"><span>Costo total</span><b>${money(cost)}</b></div>` +
        (price ? `<div><span>Precio de venta</span><b>${money(price)}</b></div><div class="${profit >= 0 ? 'pos' : 'neg'}"><span>Ganancia estimada</span><b>${money(profit)}</b></div><div class="${profit >= 0 ? 'pos' : 'neg'}"><span>Margen sobre el precio</span><b>${(profit / price * 100).toFixed(1).replace('.', ',')} %</b></div>` : '<div class="muted">Cargá el precio para ver ganancia y margen.</div>');
    };
    form.addEventListener('input', run); form.addEventListener('change', run); run();
  });
  $$('[data-calc="venta"]').forEach((form) => {
    const out = $('[data-calc-out]', form);
    const run = () => {
      let total = 0; let warn = '';
      $$('.row-item', form).forEach((r) => {
        const sel = $('select[name$="[product_id]"]', r); const opt = sel && sel.selectedOptions[0]; if (!opt || !opt.value) return;
        const unique = opt.dataset.unique === '1';
        const qtyEl = $('[name$="[quantity]"]', r); if (qtyEl) { qtyEl.disabled = unique; if (unique) qtyEl.value = 1; }
        const priceEl = $('[name$="[unit_price]"]', r); if (priceEl && !priceEl.value && opt.dataset.price) priceEl.placeholder = money(parseFloat(opt.dataset.price) / 100);
        const unit = priceEl && priceEl.value ? num(priceEl) : (parseFloat(opt.dataset.price || '0') / 100);
        const line = unit * (unique ? 1 : (parseInt(qtyEl && qtyEl.value, 10) || 1)) - num($('[name$="[discount]"]', r));
        total += line;
        const auth = $('[data-auth]', r); const agreed = parseFloat(opt.dataset.agreed || '0') / 100;
        if (auth) auth.classList.toggle('hidden', !(agreed && line < agreed));
        if (agreed && line < agreed) warn = '<div class="neg"><span>Hay una consignación por debajo del precio mínimo acordado: registrá la autorización del propietario.</span></div>';
      });
      out.innerHTML = `<div class="total"><span>Total de la venta</span><b>${money(total)}</b></div>${warn}`;
    };
    form.addEventListener('input', run); form.addEventListener('change', run); run();
  });
})();

// Validación en pantalla antes de enviar: campos obligatorios (*), largos mínimos, email, teléfono, DNI y casillas.
// Marca cada campo con su mensaje, muestra un resumen junto al botón y no deja enviar hasta que esté todo bien.
(function () {
  const visible = (el) => !el.disabled && !!(el.closest('.choice') || el).getClientRects().length;
  const PHONE = /^[+\d][\d\s()-]{5,24}$/;
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function problem(el, form) {
    const v = (el.value || '').trim();
    if (el.type === 'checkbox') return el.required && !el.checked ? (el.dataset.requiredMsg || 'Para continuar tenés que marcar esta casilla.') : '';
    if (el.type === 'radio') return el.required && !form.querySelector(`input[type=radio][name="${CSS.escape(el.name)}"]:checked`) ? (el.dataset.requiredMsg || 'Elegí una opción.') : '';
    if (el.required && !v) return el.dataset.requiredMsg || 'Este dato es obligatorio.';
    if (!v) return '';
    const min = Number(el.getAttribute('minlength') || 0);
    if (min && v.length < min) return `Escribí al menos ${min} caracteres (ahora hay ${v.length}).`;
    if (el.type === 'email' && !EMAIL.test(v)) return 'Ingresá un email válido (ej.: nombre@gmail.com).';
    if (el.dataset.validate === 'phone' && !PHONE.test(v)) return 'Ingresá un teléfono válido: solo números, espacios, + o guiones.';
    if (el.dataset.validate === 'doc' && !/^\d{7,11}$/.test(v.replace(/\D/g, ''))) return 'El DNI/CUIT debe tener entre 7 y 11 dígitos.';
    return '';
  }
  function anchorFor(el) {
    if (el.type === 'radio') return el.closest('fieldset') || el.closest('.choice-grid');
    if (el.type === 'checkbox') return el.closest('label') || el;
    return el.closest('.field') || el;
  }
  function clear(anchor) {
    if (!anchor) return;
    anchor.classList.remove('is-invalid');
    const m = anchor.type === 'checkbox' || anchor.tagName === 'LABEL' || anchor.tagName === 'FIELDSET' ? anchor.nextElementSibling : anchor.querySelector(':scope > .field-msg');
    if (m && m.classList.contains('field-msg')) m.remove();
  }
  function mark(anchor, msg) {
    anchor.classList.add('is-invalid');
    const div = document.createElement('div'); div.className = 'field-msg'; div.setAttribute('role', 'alert'); div.textContent = msg;
    if (anchor.classList.contains('field') && !anchor.matches('label')) anchor.append(div); else anchor.after(div);
  }
  document.addEventListener('submit', (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== 'post') return;
    const fields = [...form.querySelectorAll('input, textarea, select')].filter((el) => el.name && !['hidden', 'file', 'submit', 'button'].includes(el.type) && visible(el) && !el.closest('.honeypot'));
    const seen = new Set(); const errors = [];
    for (const el of fields) {
      const anchor = anchorFor(el);
      if (seen.has(anchor)) continue;
      seen.add(anchor); clear(anchor);
      const msg = problem(el, form);
      if (msg) { mark(anchor, msg); errors.push(el); }
    }
    const old = form.querySelector('.form-errors'); if (old) old.remove();
    if (!errors.length) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    const btn = form.querySelector('button[type=submit]:last-of-type') || form.lastElementChild;
    const sum = document.createElement('div'); sum.className = 'form-errors'; sum.setAttribute('role', 'alert');
    sum.textContent = errors.length === 1 ? 'Falta completar o corregir 1 dato. Está marcado en rojo.' : `Faltan completar o corregir ${errors.length} datos. Están marcados en rojo.`;
    btn.before(sum);
    const first = anchorFor(errors[0]);
    first.scrollIntoView({ behavior: 'smooth', block: 'center' });
    errors[0].focus({ preventScroll: true });
  }, true);
  // Al corregir un campo, se borra su aviso.
  const onFix = (ev) => {
    const el = ev.target; if (!el.form || !el.name) return;
    const anchor = anchorFor(el);
    if (anchor && anchor.classList.contains('is-invalid') && !problem(el, el.form)) {
      clear(anchor);
      if (!el.form.querySelector('.is-invalid')) { const s = el.form.querySelector('.form-errors'); if (s) s.remove(); }
    }
  };
  document.addEventListener('input', onFix); document.addEventListener('change', onFix);
})();

/* ── Avisos al celular (notificaciones push del portal del cliente) ── */
(function () {
  const card = document.querySelector('[data-push]');
  if (!card) return;
  const msg = card.querySelector('[data-push-msg]');
  const on = card.querySelector('[data-push-on]');
  const off = card.querySelector('[data-push-off]');
  const ios = card.querySelector('[data-push-ios]');
  const csrf = on.getAttribute('data-csrf');
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  card.hidden = false;
  if (!supported) {
    on.hidden = true;
    if (isIos && !standalone) { ios.hidden = false; msg.textContent = 'Para recibir avisos en iPhone primero agregá esta página a tu pantalla de inicio.'; }
    else msg.textContent = 'Este navegador no permite avisos. Probá desde Chrome en Android o desde Safari en iPhone (agregando la página a inicio).';
    return;
  }

  function b64ToBytes(s) {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  function post(url, data) {
    const body = new URLSearchParams(Object.assign({ _csrf: csrf }, data));
    return fetch(url, { method: 'POST', body, credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then((r) => r.json().then((j) => { if (!r.ok) throw new Error(j.error || 'Error'); return j; }));
  }
  function show(active) {
    on.hidden = active; off.hidden = !active;
    card.classList.toggle('is-on', active);
    msg.textContent = active
      ? '✓ Avisos activados en este celular. Te avisaremos cuando esté tu presupuesto y en cada novedad.'
      : 'Activá los avisos y te notificamos en este celular cuando te enviemos el presupuesto y en cada novedad de tu reparación.';
  }
  function subData(sub) {
    const j = sub.toJSON();
    return { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth };
  }

  const ready = navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(() => navigator.serviceWorker.ready);
  ready.then((reg) => reg.pushManager.getSubscription()).then((sub) => {
    if (sub && Notification.permission === 'granted') return post('/mi-ticket/avisos', subData(sub)).then(() => show(true));
    if (Notification.permission === 'denied') msg.textContent = 'Los avisos están bloqueados para este sitio. Habilitalos desde la configuración del navegador (ícono del candado) y recargá la página.';
  }).catch(() => {});

  on.addEventListener('click', function () {
    on.disabled = true;
    Promise.resolve(Notification.requestPermission()).then((perm) => {
      if (perm !== 'granted') throw new Error('No diste permiso para mostrar avisos. Podés habilitarlo desde la configuración del navegador.');
      return Promise.all([ready, fetch('/mi-ticket/avisos/clave', { credentials: 'same-origin' }).then((r) => r.json())]);
    }).then(([reg, k]) => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(k.publicKey) }))
      .then((sub) => post('/mi-ticket/avisos', subData(sub)))
      .then(() => show(true))
      .catch((e) => {
        const ours = e && e.name === 'Error' && /[áéíóúñ]|permiso|avisos/i.test(e.message);
        msg.textContent = ours ? e.message : 'No se pudo activar los avisos en este navegador. Probá desde Chrome en Android, o desde Safari en iPhone agregando la página a inicio.';
      })
      .finally(() => { on.disabled = false; });
  });

  off.addEventListener('click', function () {
    ready.then((reg) => reg.pushManager.getSubscription()).then((sub) => {
      if (!sub) return show(false);
      return post('/mi-ticket/avisos/baja', { endpoint: sub.endpoint }).then(() => sub.unsubscribe()).then(() => show(false));
    }).catch((e) => { msg.textContent = e.message; });
  });
})();
