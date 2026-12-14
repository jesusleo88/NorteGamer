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
    if (f.dataset.busy !== 'off') setTimeout(() => $$('button[type=submit]', f).forEach((b) => { b.disabled = true; }), 0);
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
})();
