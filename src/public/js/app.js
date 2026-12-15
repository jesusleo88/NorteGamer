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

// Casillas obligatorias (consentimiento de datos, etc.): no deja enviar el formulario y muestra un aviso junto a la casilla.
document.addEventListener('submit', (ev) => {
  const form = ev.target;
  const box = [...form.querySelectorAll('input[type=checkbox][required]')].find((c) => !c.checked && !c.disabled);
  if (!box) return;
  ev.preventDefault();
  const label = box.closest('label') || box;
  let msg = label.nextElementSibling;
  if (!msg || !msg.classList.contains('check-error')) {
    msg = document.createElement('div');
    msg.className = 'check-error'; msg.setAttribute('role', 'alert');
    msg.textContent = box.dataset.requiredMsg || 'Para continuar tenés que marcar esta casilla.';
    label.after(msg);
    box.addEventListener('change', () => { if (box.checked) { msg.remove(); label.classList.remove('check-missing'); } }, { once: false });
  }
  label.classList.add('check-missing');
  label.scrollIntoView({ behavior: 'smooth', block: 'center' });
  box.focus({ preventScroll: true });
}, true);
