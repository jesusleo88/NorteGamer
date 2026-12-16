'use strict';
/**
 * Normaliza un teléfono al formato internacional que pide WhatsApp (solo dígitos, sin +).
 * Pensado para Argentina: 011 15-1234-5678 → 5491112345678; 351 155 123456 → 5493515123456.
 * Devuelve null si el número no parece válido.
 */
function toWhatsApp(raw, countryCode = '54') {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return null;
  if (String(raw).trim().startsWith('+') || (countryCode && d.startsWith(countryCode) && d.length > 10)) {
    if (countryCode === '54' && d.startsWith('54') && !d.startsWith('549')) d = '549' + d.slice(2);
    return d.length >= 11 && d.length <= 15 ? d : null;
  }
  d = d.replace(/^00/, '').replace(/^0/, '');
  if (countryCode !== '54') return d.length >= 8 ? countryCode + d : null;
  // Argentina: código de área (2 a 4 dígitos) + número = 10 dígitos. El "15" de celular se quita.
  if (d.length === 12) {
    for (const k of [2, 3, 4]) {
      if (d.slice(k, k + 2) === '15') { d = d.slice(0, k) + d.slice(k + 2); break; }
    }
  }
  if (d.length === 10) return '549' + d;
  if (d.length === 11 && d.startsWith('9')) return '54' + d;
  return null;
}
module.exports = { toWhatsApp };
