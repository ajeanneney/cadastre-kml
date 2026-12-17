(function () {
  'use strict';
  const C = window.Cadastre;
  const $ = id => document.getElementById(id);
  const cache = new Map(); // `${version}/${insee}` -> Promise<Map>
  let colorMap = {}; // clé de groupe (C.colorKey) -> couleur choisie
  let lastItems = [];

  const wmts = layer => `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}` +
    '&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/png&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
  const plan = L.tileLayer(wmts('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2'), { maxZoom: 19, attribution: '© IGN' });
  const ortho = L.tileLayer(wmts('ORTHOIMAGERY.ORTHOPHOTOS').replace('image/png', 'image/jpeg'), { maxZoom: 19, attribution: '© IGN' });
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
  const cadastreWms = L.tileLayer(wmts('CADASTRALPARCELS.PARCELLAIRE_EXPRESS').replace('STYLE=normal', 'STYLE=PCI%20vecteur'), { maxZoom: 20, attribution: '© IGN' });
  const map = L.map('map', { layers: [plan] }).setView([46.6, 2.4], 6);
  L.control.layers({ 'Plan IGN': plan, 'Photographies aériennes': ortho, 'OpenStreetMap': osm }, { 'Cadastre': cadastreWms }).addTo(map);
  const parcelsLayer = L.featureGroup().addTo(map);

  function log(msg, cls) {
    const div = document.createElement('div');
    if (cls) div.className = cls;
    div.textContent = msg;
    $('log').appendChild(div);
    $('log').scrollTop = $('log').scrollHeight;
  }

  function styleOpts() {
    return {
      fillOpacity: Math.max(0, Math.min(1, parseFloat($('fillOpacity').value) || 0)),
      lineWidth: Math.max(0, parseFloat($('lineWidth').value) || 0),
      lineColor: $('sameLine').checked ? $('lineColor').value : null,
      defaultColor: $('defaultColor').value,
    };
  }

  function colorize() {
    const o = styleOpts();
    lastItems.forEach(it => { it.color = C.resolveColor(it.entry, colorMap, o.defaultColor); });
  }

  function redraw(fit) {
    colorize();
    const o = styleOpts();
    parcelsLayer.clearLayers();
    lastItems.forEach(it => {
      const p = it.feature.properties || {};
      L.geoJSON(it.feature, {
        style: { color: o.lineColor || it.color, weight: o.lineWidth, fillColor: it.color, fillOpacity: o.fillOpacity },
      }).bindPopup(`<b>${C.escapeXml(it.entry.id)}</b><br>Commune ${C.escapeXml(p.commune || it.entry.insee)} – section ${it.entry.section} n° ${it.entry.numero}` +
        (p.contenance != null ? `<br>${p.contenance} m²` : '') + (it.entry.group ? `<br>Groupe : ${C.escapeXml(it.entry.group)}` : ''))
        .bindTooltip(it.entry.id).addTo(parcelsLayer);
    });
    if (fit && lastItems.length) map.fitBounds(parcelsLayer.getBounds(), { padding: [20, 20] });
    document.querySelectorAll('#surfaces input[type=color]').forEach(inp => {
      const it = lastItems.find(i => C.colorKey(i.entry) === inp.dataset.key);
      if (it && document.activeElement !== inp) inp.value = it.color;
    });
  }

  function setGroupColor(key, color) {
    if (key === 'd') $('defaultColor').value = color;
    else colorMap[key] = color;
    redraw(false);
  }

  function renderSurfaces() {
    const el = $('surfaces');
    el.innerHTML = '';
    if (!lastItems.length) return;
    const s = C.summarize(lastItems);
    const table = document.createElement('table');
    const row = (cells, tag) => {
      const tr = document.createElement('tr');
      cells.forEach(c => {
        const td = document.createElement(tag || 'td');
        if (c instanceof Node) td.appendChild(c); else td.textContent = c;
        tr.appendChild(td);
      });
      table.appendChild(tr);
    };
    row(['Couleur', 'Groupe', 'Parcelles', 'Surface'], 'th');
    s.groups.forEach(g => {
      const sw = document.createElement('input');
      sw.type = 'color';
      sw.value = g.color;
      sw.dataset.key = g.key;
      sw.title = 'Changer la couleur de ce groupe';
      sw.addEventListener('input', () => setGroupColor(g.key, sw.value));
      row([sw, g.label, g.count, C.formatHa(g.m2) + (g.missing ? ' *' : '')]);
    });
    row(['', 'Total', s.count, C.formatHa(s.m2) + (s.missing ? ' *' : '')], 'th');
    el.appendChild(table);
    const tip = document.createElement('p');
    tip.className = 'hint';
    tip.textContent = 'Cliquez sur une couleur pour la modifier. La carte et le KML sont mis à jour.';
    el.appendChild(tip);
    if (s.missing) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = `* ${s.missing} parcelle(s) sans contenance cadastrale, non comptée(s).`;
      el.appendChild(p);
    }
  }

  function getCommune(version, insee) {
    const key = version + '/' + insee;
    if (!cache.has(key)) {
      const p = C.fetchCommune(version, insee);
      p.catch(() => cache.delete(key));
      cache.set(key, p);
    }
    return cache.get(key);
  }

  async function load() {
    $('log').innerHTML = '';
    $('btnLoad').disabled = true;
    $('btnKml').disabled = true;
    try {
      if (typeof DecompressionStream === 'undefined') throw new Error('Navigateur trop ancien (DecompressionStream indisponible).');
      const { entries, invalid } = C.parseInput($('input').value);
      invalid.forEach(x => log(`Ligne ${x.line} invalide : ${x.value}`, 'err'));
      if (!entries.length) { log('Aucune référence valide.', 'err'); return; }
      const keys = new Set(entries.map(C.colorKey));
      colorMap = C.groupColors(entries, Object.fromEntries(Object.entries(colorMap).filter(([k]) => keys.has(k))));

      const version = $('version').value.trim() || 'latest';
      const communes = [...new Set(entries.map(e => e.insee))];
      log(`${entries.length} parcelle(s) sur ${communes.length} commune(s)…`);
      const found = new Map();
      await C.mapLimit(communes, 4, async insee => {
        try {
          const idx = await getCommune(version, insee);
          found.set(insee, idx);
          log(`Commune ${insee} : ${idx.size} parcelles chargées`);
        } catch (e) {
          log(`Commune ${insee} : échec (${e.message})`, 'err');
        }
      });

      lastItems = [];
      const missing = [];
      entries.forEach(entry => {
        const feature = found.get(entry.insee) && found.get(entry.insee).get(entry.id);
        if (feature) lastItems.push({ entry, feature, color: null });
        else missing.push(entry.id);
      });
      if (missing.length) log(`Introuvables (${missing.length}) : ${missing.join(', ')}`, 'err');
      log(`${lastItems.length} parcelle(s) trouvée(s).`, lastItems.length ? 'ok' : 'err');
      redraw(true);
      renderSurfaces();
      $('btnKml').disabled = !lastItems.length;
    } catch (e) {
      log('Erreur : ' + e.message, 'err');
    } finally {
      $('btnLoad').disabled = false;
    }
  }

  function downloadKml() {
    colorize();
    const o = styleOpts();
    const name = $('docName').value.trim() || 'Parcelles';
    const kml = C.buildKml(lastItems, { name, fillOpacity: o.fillOpacity, lineColor: o.lineColor, lineWidth: o.lineWidth });
    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name.replace(/[^\w\-]+/g, '_') + '.kml';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    log(`KML généré (${lastItems.length} parcelles).`, 'ok');
  }

  $('csv').addEventListener('change', async ev => {
    const file = ev.target.files[0];
    if (!file) return;
    const text = await file.text();
    const cur = $('input').value.trim();
    $('input').value = (cur ? cur + '\n' : '') + text.trim();
    ev.target.value = '';
  });
  $('btnLoad').addEventListener('click', load);
  $('btnKml').addEventListener('click', downloadKml);
  ['defaultColor', 'fillOpacity', 'sameLine', 'lineColor', 'lineWidth'].forEach(id =>
    $(id).addEventListener('input', () => redraw(false)));
})();
