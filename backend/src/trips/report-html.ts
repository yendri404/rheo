import type { TripReport } from './trip.ts';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('es-VE', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function formatTime(iso: string | null): string {
  if (!iso) return 'Pendiente';
  return new Date(iso).toLocaleTimeString('es-VE', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

// Same Rheo van + bulb logo used across the app (364:266).
const LOGO_SVG = `<svg width="64" height="47" viewBox="0 0 364 266" xmlns="http://www.w3.org/2000/svg" fill="none" aria-hidden="true">
  <path fill="#FFFFFF" d="M26 6H202C238 6 258 22 268 42L288 102C336 114 350 134 350 162V201C350 214.333 343.333 221 330 221H306C306 197.804 287.196 179 264 179C240.804 179 222 197.804 222 221H134C134 197.804 115.196 179 92 179C68.804 179 50 197.804 50 221H26C12.667 221 6 214.333 6 201V26C6 12.667 12.667 6 26 6Z"/>
  <circle cx="92" cy="221" r="34" fill="#FFFFFF"/>
  <circle cx="264" cy="221" r="34" fill="#FFFFFF"/>
  <rect x="212" y="116" width="60" height="52" rx="10" stroke="#2D8665" stroke-width="4" stroke-linejoin="round"/>
  <path d="M226 134H242" stroke="#2D8665" stroke-width="4" stroke-linecap="round"/>
  <circle cx="92" cy="221" r="8" fill="#2D8665"/>
  <circle cx="264" cy="221" r="8" fill="#2D8665"/>
  <path d="M213 31C233 31 244 37 250 47L265 101H213Z" fill="#2D8665" stroke="#2D8665" stroke-width="6" stroke-linejoin="round"/>
  <path fill="#2D8665" d="M84.98 129.245C61.813 133.153 38.778 121.634 28.007 100.754C17.236 79.875 21.201 54.427 37.814 37.814C54.427 21.201 79.875 17.236 100.754 28.007C121.634 38.778 133.153 61.813 129.245 84.98C132.569 95.799 136.811 102.87 145.296 111.355L111.355 145.296C102.87 136.811 95.799 132.569 84.98 129.245Z"/>
  <rect x="107.983" y="128.983" width="52" height="10" rx="5" fill="#2D8665" transform="matrix(0.707107 -0.707107 0.707107 0.707107 -55.497475 133.982756)"/>
  <rect x="120.175" y="138.175" width="46" height="10" rx="5" fill="#2D8665" transform="matrix(0.707107 -0.707107 0.707107 0.707107 -59.305087 143.175144)"/>
  <path fill="#2D8665" d="M138.225 159.439L159.438 138.225C164.153 142.939 162.974 148.832 155.903 155.903C148.832 162.974 142.939 164.153 138.225 159.439Z"/>
  <g stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none">
    <path d="M119.134 134.69L78.121 93.678M134.69 119.134L93.678 78.121"/>
    <path d="M78.121 93.678L72.111 79.889L85.899 85.899L79.889 72.111L93.678 78.121"/>
  </g>
</svg>`;

/**
 * Generates a self-contained, print-ready HTML report for a trip using Rheo branding.
 * Works both for "Imprimir / Guardar PDF" in a browser tab and as a downloadable HTML file.
 */
export function renderTripReportHtml(report: TripReport): string {
  const isPickup = report.route.kind === 'pickup';
  const timeHeader = isPickup ? 'Hora de recogida' : 'Hora de parada';
  const kindLabel = isPickup ? 'Recogida' : 'Destino';
  const dateLabel = formatDate(report.startedAt);
  const startedTime = formatTime(report.startedAt);
  const finishedTime = report.finishedAt ? formatTime(report.finishedAt) : 'En curso';

  const rowsHtml =
    report.passengers.length === 0
      ? `<tr><td colspan="4" class="empty">No hubo pasajeros anotados en esta ruta.</td></tr>`
      : report.passengers
          .map(
            (p) => `
          <tr>
            <td class="order"><span>${p.order}</span></td>
            <td class="name">${escapeHtml(p.name)}</td>
            <td class="address">${escapeHtml(p.address || 'Sin dirección')}</td>
            <td class="time ${p.confirmedAt ? '' : 'pending'}">${escapeHtml(formatTime(p.confirmedAt))}</td>
          </tr>`,
          )
          .join('');

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Rheo · ${escapeHtml(report.route.name)} (${escapeHtml(dateLabel)})</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Comfortaa:wght@400;700&display=swap" />
  <style>
    :root {
      --primary: #2D8665;
      --dark: #22393A;
      --bg: #EAF0F1;
      --muted: #477678;
      --border: #D3DCDD;
      --accent: #FFC105;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: var(--bg);
      color: var(--dark);
      font-family: 'Comfortaa', system-ui, -apple-system, sans-serif;
    }
    .sheet {
      max-width: 820px;
      margin: 0 auto;
      background: #FFFFFF;
      border-radius: 20px;
      overflow: hidden;
      box-shadow: 0 10px 30px rgba(34, 57, 58, 0.12);
    }
    .hero {
      background: var(--primary);
      color: #FFFFFF;
      padding: 28px 32px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
    }
    .hero-brand {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .eyebrow {
      margin: 0 0 4px;
      font-size: 12px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      opacity: 0.85;
    }
    h1 {
      margin: 0;
      font-size: 28px;
      font-weight: 700;
    }
    .badge {
      display: inline-block;
      background: var(--accent);
      color: var(--dark);
      font-size: 12px;
      font-weight: 700;
      padding: 5px 12px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .meta {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
      gap: 16px;
      padding: 20px 32px;
      background: #F6F9F9;
      border-bottom: 1px solid var(--border);
    }
    .meta-item small {
      display: block;
      font-size: 11px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
      margin-bottom: 4px;
    }
    .meta-item strong {
      font-size: 14px;
      color: var(--dark);
    }
    .content { padding: 24px 32px 32px; }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th {
      text-align: left;
      font-size: 12px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      padding: 10px 12px;
      border-bottom: 2px solid var(--primary);
    }
    td {
      padding: 12px;
      border-bottom: 1px solid var(--border);
      font-size: 14px;
      vertical-align: middle;
    }
    tr:last-child td { border-bottom: 0; }
    .order span {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      border-radius: 50%;
      background: var(--bg);
      color: var(--dark);
      font-weight: 700;
      font-size: 12px;
    }
    .name { font-weight: 700; }
    .address { color: var(--muted); font-size: 13px; }
    .time { font-weight: 700; color: var(--primary); white-space: nowrap; }
    .time.pending { color: var(--muted); font-weight: 400; }
    .empty {
      text-align: center;
      color: var(--muted);
      padding: 32px 12px;
    }
    .actions {
      max-width: 820px;
      margin: 16px auto 0;
      display: flex;
      justify-content: flex-end;
      gap: 12px;
    }
    .btn {
      font-family: inherit;
      font-size: 14px;
      font-weight: 700;
      border: 0;
      border-radius: 10px;
      padding: 11px 18px;
      cursor: pointer;
      background: var(--primary);
      color: #FFFFFF;
    }
    @media print {
      body { background: #FFFFFF; padding: 0; }
      .sheet { box-shadow: none; border-radius: 0; }
      .actions { display: none; }
      .hero, .badge, .order span { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <article class="sheet">
    <header class="hero">
      <div class="hero-brand">
        ${LOGO_SVG}
        <div>
          <p class="eyebrow">Rheo · ${escapeHtml(report.companyName)}</p>
          <h1>Ruta ${escapeHtml(report.route.name)}</h1>
        </div>
      </div>
      <span class="badge">${escapeHtml(kindLabel)}</span>
    </header>

    <section class="meta">
      <div class="meta-item">
        <small>Fecha</small>
        <strong style="text-transform: capitalize;">${escapeHtml(dateLabel)}</strong>
      </div>
      <div class="meta-item">
        <small>Horario</small>
        <strong>${escapeHtml(startedTime)} – ${escapeHtml(finishedTime)}</strong>
      </div>
      <div class="meta-item">
        <small>Chofer</small>
        <strong>${escapeHtml(report.driverName ?? '—')}</strong>
      </div>
      <div class="meta-item">
        <small>Pasajeros</small>
        <strong>${report.passengers.length}</strong>
      </div>
    </section>

    <section class="content">
      <table>
        <thead>
          <tr>
            <th style="width: 52px;">Orden</th>
            <th>Pasajero</th>
            <th>Dirección</th>
            <th>${escapeHtml(timeHeader)}</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </section>
  </article>

  <div class="actions">
    <button class="btn" type="button" onclick="window.print()">Imprimir / Guardar PDF</button>
  </div>
</body>
</html>`;
}
