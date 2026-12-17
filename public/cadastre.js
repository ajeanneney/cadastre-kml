/* Logique pure : parsing des références, accès aux données Etalab, génération KML. */
(function (root) {
  'use strict';

  const ID_RE = /^(\d[\dAB]\d{3})(\d{3})([0-9A-Z]{2})(\d{4})$/;
  const HEX_RE = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;
  const PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4',
    '#f032e6', '#bfef45', '#ffe119', '#469990', '#9a6324', '#800000', '#808000', '#000075'];
  const BASE_URL = 'https://cadastre.s3.rbx.io.cloud.ovh.net/etalab-cadastre';

  function normalizeId(raw) {
    return String(raw || '').replace(/\s+/g, '').toUpperCase();
  }

  function parseId(raw) {
    const id = normalizeId(raw);
    const m = ID_RE.exec(id);
    if (!m) return null;
    return { id, insee: m[1], prefixe: m[2], section: m[3], numero: m[4] };
  }

  function departementOf(insee) {
    return insee.startsWith('97') ? insee.slice(0, 3) : insee.slice(0, 2);
  }

  function communeUrl(version, insee) {
    return `${BASE_URL}/${version}/geojson/communes/${departementOf(insee)}/${insee}/cadastre-${insee}-parcelles.json.gz`;
  }

  function normalizeHex(v) {
    const m = HEX_RE.exec(String(v || '').trim());
    if (!m) return null;
    let h = m[1].toLowerCase();
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    return '#' + h;
  }

  /**
   * Parse un texte (saisie libre ou CSV). Chaque ligne : ID[;couleur|groupe].
   * Séparateurs acceptés : ; , tabulation. Les lignes d'en-tête et vides sont ignorées.
   * Retourne { entries: [{id, insee, ..., color|null, group|null, line}], invalid: [{line, value}] }.
   */
  function parseInput(text) {
    const entries = [];
    const invalid = [];
    const seen = new Set();
    String(text || '').split(/\r?\n/).forEach((rawLine, i) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      const cols = line.split(/[;,\t]/).map(c => c.trim().replace(/^"(.*)"$/, '$1').trim());
      const parsed = parseId(cols[0]);
      if (!parsed) {
        if (!/\d/.test(cols[0])) return; // ligne d'en-tête
        invalid.push({ line: i + 1, value: line });
        return;
      }
      if (seen.has(parsed.id)) return;
      seen.add(parsed.id);
      const extra = cols[1] || '';
      const color = normalizeHex(extra);
      parsed.color = color;
      parsed.group = !color && extra ? extra : null;
      parsed.line = i + 1;
      entries.push(parsed);
    });
    return { entries, invalid };
  }

  /** Clé de groupe de couleur : groupe nommé, couleur saisie (#hex) ou couleur par défaut. */
  function colorKey(entry) {
    if (entry.group) return 'g:' + entry.group;
    if (entry.color) return 'c:' + entry.color;
    return 'd';
  }

  function keyLabel(key) {
    if (key === 'd') return 'Couleur par défaut';
    if (key.startsWith('c:')) return 'Couleur saisie ' + key.slice(2);
    return key.slice(2);
  }

  /** Complète `existing` (clé -> couleur) avec une couleur de palette pour chaque nouveau groupe nommé. */
  function groupColors(entries, existing) {
    const map = Object.assign({}, existing || {});
    let n = Object.keys(map).filter(k => k.startsWith('g:')).length;
    entries.forEach(e => {
      const k = colorKey(e);
      if (e.group && !map[k]) map[k] = PALETTE[n++ % PALETTE.length];
    });
    return map;
  }

  /** colorMap : clé -> couleur choisie (prioritaire sur la couleur saisie). */
  function resolveColor(entry, colorMap, defaultColor) {
    return (colorMap && colorMap[colorKey(entry)]) || entry.color || defaultColor;
  }

  /**
   * Surface par groupe de couleur. items : [{ entry, feature, color }]
   * Retourne { groups: [{ key, label, color, count, m2, missing }], count, m2, missing } ;
   * `missing` = nombre de parcelles sans contenance.
   */
  function summarize(items) {
    const byKey = new Map();
    let m2 = 0, missing = 0;
    items.forEach(({ entry, feature, color }) => {
      const key = colorKey(entry);
      if (!byKey.has(key)) byKey.set(key, { key, label: keyLabel(key), color, count: 0, m2: 0, missing: 0 });
      const g = byKey.get(key);
      g.count++;
      const c = Number(feature.properties && feature.properties.contenance);
      if (Number.isFinite(c)) { g.m2 += c; m2 += c; } else { g.missing++; missing++; }
    });
    return { groups: [...byKey.values()], count: items.length, m2, missing };
  }

  function formatHa(m2) {
    return (m2 / 10000).toLocaleString('fr-FR', { minimumFractionDigits: 4, maximumFractionDigits: 4 }) + ' ha';
  }

  /** #rrggbb + opacité (0..1) -> aabbggrr (format KML). */
  function hexToKml(hex, opacity) {
    const h = normalizeHex(hex) || '#ff0000';
    const a = Math.round(Math.max(0, Math.min(1, opacity)) * 255).toString(16).padStart(2, '0');
    return (a + h.slice(5, 7) + h.slice(3, 5) + h.slice(1, 3)).toLowerCase();
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[<>&'"]/g, c =>
      ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
  }

  function ringKml(ring) {
    return '<coordinates>' + ring.map(c => `${c[0]},${c[1]}`).join(' ') + '</coordinates>';
  }

  function polygonKml(rings) {
    let s = '<Polygon><outerBoundaryIs><LinearRing>' + ringKml(rings[0]) + '</LinearRing></outerBoundaryIs>';
    for (let i = 1; i < rings.length; i++) {
      s += '<innerBoundaryIs><LinearRing>' + ringKml(rings[i]) + '</LinearRing></innerBoundaryIs>';
    }
    return s + '</Polygon>';
  }

  function geometryKml(g) {
    if (!g) return '';
    if (g.type === 'Polygon') return polygonKml(g.coordinates);
    if (g.type === 'MultiPolygon') {
      if (g.coordinates.length === 1) return polygonKml(g.coordinates[0]);
      return '<MultiGeometry>' + g.coordinates.map(polygonKml).join('') + '</MultiGeometry>';
    }
    throw new Error('Géométrie non supportée : ' + g.type);
  }

  /**
   * items : [{ entry, feature, color }]
   * opts  : { name, fillOpacity, lineColor, lineWidth, outlineOnly }
   */
  function buildKml(items, opts) {
    const o = Object.assign({ name: 'Parcelles', fillOpacity: 0.5, lineColor: null, lineWidth: 2 }, opts);
    const styles = new Map();
    const styleId = color => {
      if (!styles.has(color)) styles.set(color, 's' + color.slice(1));
      return styles.get(color);
    };
    const placemark = ({ entry, feature, color }) => {
      const p = feature.properties || {};
      const desc = [
        `Commune : ${p.commune || entry.insee}`,
        `Section : ${entry.section}`,
        `Numéro : ${entry.numero}`,
        p.contenance != null ? `Contenance : ${p.contenance} m²` : null,
        entry.group ? `Groupe : ${entry.group}` : null,
      ].filter(Boolean).join('<br/>');
      return `<Placemark><name>${esc(entry.id)}</name>` +
        `<description>${esc(desc)}</description>` +
        `<styleUrl>#${styleId(color)}</styleUrl>` +
        '<ExtendedData>' +
        `<Data name="id"><value>${esc(entry.id)}</value></Data>` +
        `<Data name="commune"><value>${esc(p.commune || entry.insee)}</value></Data>` +
        `<Data name="section"><value>${esc(entry.section)}</value></Data>` +
        `<Data name="numero"><value>${esc(entry.numero)}</value></Data>` +
        (p.contenance != null ? `<Data name="contenance"><value>${esc(p.contenance)}</value></Data>` : '') +
        (entry.group ? `<Data name="groupe"><value>${esc(entry.group)}</value></Data>` : '') +
        '</ExtendedData>' +
        geometryKml(feature.geometry) + '</Placemark>';
    };

    const groups = new Map();
    items.forEach(it => {
      const k = it.entry.group || '';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    });
    let body = '';
    for (const [g, list] of groups) {
      const pm = list.map(placemark).join('\n');
      if (g) {
        const s = summarize(list);
        const desc = `${s.count} parcelle(s) – ${formatHa(s.m2)}`;
        body += `<Folder><name>${esc(g)}</name><description>${esc(desc)}</description>\n${pm}\n</Folder>\n`;
      } else {
        body += pm + '\n';
      }
    }

    let styleXml = '';
    for (const [color, id] of styles) {
      const line = hexToKml(o.lineColor || color, 1);
      styleXml += `<Style id="${id}"><LineStyle><color>${line}</color><width>${o.lineWidth}</width></LineStyle>` +
        `<PolyStyle><color>${hexToKml(color, o.fillOpacity)}</color>` +
        `<fill>${o.fillOpacity > 0 ? 1 : 0}</fill><outline>${o.lineWidth > 0 ? 1 : 0}</outline></PolyStyle></Style>\n`;
    }

    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n' +
      `<name>${esc(o.name)}</name>\n` + styleXml + body +
      '</Document>\n</kml>\n';
  }

  /** Télécharge et décompresse le fichier parcelles d'une commune ; retourne Map id -> feature. */
  async function fetchCommune(version, insee, fetchImpl) {
    const f = fetchImpl || root.fetch.bind(root);
    const res = await f(communeUrl(version, insee));
    if (!res.ok) throw new Error(`HTTP ${res.status} pour la commune ${insee}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    let text;
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      text = await new Response(stream).text();
    } else {
      text = new TextDecoder().decode(buf);
    }
    const fc = JSON.parse(text);
    const map = new Map();
    for (const feat of fc.features || []) {
      const id = feat.id || (feat.properties && feat.properties.id);
      if (id) map.set(id, feat);
    }
    return map;
  }

  async function mapLimit(items, limit, fn) {
    const results = new Array(items.length);
    let i = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        results[idx] = await fn(items[idx], idx);
      }
    });
    await Promise.all(workers);
    return results;
  }

  const api = { ID_RE, PALETTE, parseId, normalizeId, departementOf, communeUrl, normalizeHex, parseInput,
    colorKey, groupColors, resolveColor, summarize, formatHa, hexToKml, buildKml, fetchCommune, mapLimit, escapeXml: esc };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Cadastre = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
