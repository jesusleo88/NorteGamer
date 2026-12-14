/* Panel de firma manuscrita (canvas) → PNG en un campo oculto. */
(function () {
  'use strict';
  document.querySelectorAll('[data-sigpad]').forEach((pad) => {
    const canvas = pad.querySelector('canvas');
    const input = document.getElementById(pad.dataset.sigpad);
    const clearBtn = document.querySelector(`[data-sig-clear="${pad.dataset.sigpad}"]`);
    const ctx = canvas.getContext('2d');
    let drawing = false; let last = null; let strokes = 0;
    const resize = () => {
      const r = canvas.getBoundingClientRect(); const ratio = Math.max(window.devicePixelRatio || 1, 1);
      canvas.width = r.width * ratio; canvas.height = r.height * ratio; ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0b0b0d';
      strokes = 0; input.value = ''; pad.classList.remove('signed');
    };
    const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    canvas.addEventListener('pointerdown', (e) => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.arc(last.x, last.y, 1.1, 0, Math.PI * 2); ctx.fill(); });
    canvas.addEventListener('pointermove', (e) => { if (!drawing) return; const p = pos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; strokes++; });
    const end = () => { if (!drawing) return; drawing = false; if (strokes > 8) { input.value = canvas.toDataURL('image/png'); pad.classList.add('signed'); } };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end); canvas.addEventListener('pointerleave', end);
    if (clearBtn) clearBtn.addEventListener('click', () => { ctx.clearRect(0, 0, canvas.width, canvas.height); strokes = 0; input.value = ''; pad.classList.remove('signed'); });
    window.addEventListener('resize', () => { if (!input.value) resize(); });
    resize();
    const form = pad.closest('form');
    form.addEventListener('submit', (e) => {
      if (pad.dataset.required === '1' && !input.value) { e.preventDefault(); e.stopImmediatePropagation(); alert('Dibujá tu firma en el recuadro antes de confirmar.'); }
    }, true);
  });
})();
