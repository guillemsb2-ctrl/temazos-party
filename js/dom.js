// Utilidades de pantalla compartidas por todas las vistas.

// Escapa texto antes de meterlo en HTML (nombres de jugadores, títulos, enlaces).
export function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function chipButton({ text, active, attrs = {} }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `chip${active ? ' active' : ''}`;
  button.textContent = text;
  Object.entries(attrs).forEach(([k, v]) => button.setAttribute(k, v));
  return button;
}

export function segmentButton({ text, active, attrs = {} }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `segment${active ? ' active' : ''}`;
  button.textContent = text;
  Object.entries(attrs).forEach(([k, v]) => button.setAttribute(k, v));
  return button;
}
