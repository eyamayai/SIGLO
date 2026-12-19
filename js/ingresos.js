document.addEventListener('DOMContentLoaded', () => {
  const VERSION = '20261021-2';
  const pdfInput = document.getElementById('pdfInput');
  const selectPdfBtn = document.getElementById('selectPdfBtn');
  const processPdfBtn = document.getElementById('processPdfBtn');
  const dropZone = document.getElementById('dropZone');
  const selectedFile = document.getElementById('selectedFile');
  const catalogStatus = document.getElementById('catalogStatus');
  const processMessage = document.getElementById('processMessage');
  const resultsSection = document.getElementById('resultsSection');
  const clearBtn = document.getElementById('clearBtn');
  const registerBtn = document.getElementById('registerBtn');
  const allocationBody = document.getElementById('allocationBody');

  let currentFile = null;
  let catalog = [];
  let catalogMap = new Map();
  let dominionMap = new Map();
  let locations = [];
  let locationMap = new Map();
  let currentRows = [];
  let currentMetadata = {};
  let blockingIssues = [];
  let currentAllocations = new Map();
  let ingresoRegistrado = false;

  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }

  const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');

  const normalizeCode = (value) => String(value ?? '').trim();
  const normalizeTopology = (value) => String(value ?? '').trim().toUpperCase();
  const isSerialTopology = (value) => {
    const top = normalizeTopology(value);
    return top.includes('CON PERFIL DE SERIE') && !top.includes('SIN PERFIL DE SERIE');
  };

  const normalizeDominion = (value) => String(value ?? '').trim().toUpperCase();

  function buildDominionMap(items) {
    const owners = new Map();
    (items || []).forEach(item => {
      const sap = normalizeCode(item.codigo_sap);
      (Array.isArray(item.dominios) ? item.dominios : []).forEach(rawDominion => {
        const dominio = normalizeDominion(rawDominion);
        if (!dominio) return;
        if (!owners.has(dominio)) owners.set(dominio, new Set());
        owners.get(dominio).add(sap);
      });
    });

    return new Map([...owners.entries()].map(([dominio, set]) => {
      const codigos = [...set].filter(Boolean).sort();
      return [dominio, {
        codigo_sap: codigos.length === 1 ? codigos[0] : null,
        codigos,
        ambiguo: codigos.length > 1
      }];
    }));
  }

  function resolveDocumentSap(rawSap, rawDominion) {
    const original = normalizeCode(rawSap);
    const dominio = normalizeDominion(rawDominion);
    const match = dominionMap.get(dominio);

    if (!match) return { codigo_sap: original, original, dominio, normalizado: false, ambiguo: false };

    if (match.ambiguo) {
      if (match.codigos.includes(original)) {
        return { codigo_sap: original, original, dominio, normalizado: false, ambiguo: false };
      }
      return { codigo_sap: original, original, dominio, normalizado: false, ambiguo: true, codigos: match.codigos };
    }

    const resolved = match.codigo_sap || original;
    return {
      codigo_sap: resolved,
      original,
      dominio,
      normalizado: Boolean(resolved && original !== resolved),
      ambiguo: false
    };
  }

  async function loadCatalog() {
    try {
      const supabase = window.sigloSupabase;

      if (supabase) {
        const [codesResult, locationsResult] = await Promise.all([
          supabase.rpc('consultar_catalogo_codigos'),
          supabase.rpc('consultar_catalogo_ubicaciones')
        ]);

        if (!codesResult.error && Array.isArray(codesResult.data) && codesResult.data.length) {
          catalog = codesResult.data;
        }

        if (!locationsResult.error && Array.isArray(locationsResult.data) && locationsResult.data.length) {
          locations = locationsResult.data;
        }
      }

      if (!locations.length) {
        const locationResponse = await fetch(`data/Ubicaciones.json?v=${VERSION}`, { cache: 'no-store' });
        if (!locationResponse.ok) throw new Error(`Ubicaciones.json · HTTP ${locationResponse.status}`);
        locations = await locationResponse.json();
      }

      if (!catalog.length) {
        const topologyResponse = await fetch(`data/CodigosSAP.json?v=${VERSION}`, { cache: 'no-store' });
        if (!topologyResponse.ok) throw new Error(`CodigosSAP.json · HTTP ${topologyResponse.status}`);
        catalog = await topologyResponse.json();
      }

      locations = [...locations].sort((a,b) => String(a.ubicacion||'').localeCompare(String(b.ubicacion||''), 'es'));

      catalogMap = new Map(catalog.map(item => [normalizeCode(item.codigo_sap), item]));
      dominionMap = buildDominionMap(catalog);
      locationMap = new Map(locations.map(item => [normalizeCode(item.ubicacion), String(item.segmento || '').trim()]));

      catalogStatus.textContent = `Catálogos listos · ${catalog.length} códigos SAP · ${locations.length} ubicaciones`;
      catalogStatus.className = 'catalog-status ready';
      updateProcessButton();
    } catch (error) {
      catalogStatus.textContent = 'No fue posible cargar los catálogos de SIGLO';
      catalogStatus.className = 'catalog-status error';
      processMessage.textContent = 'No fue posible consultar los catálogos necesarios.';
      processMessage.className = 'process-message error';
      console.error(error);
    }
  }

  function updateProcessButton() {
    processPdfBtn.disabled = !(currentFile && catalogMap.size && locationMap.size && window.pdfjsLib);
  }

  function setFile(file) {
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      processMessage.textContent = 'Selecciona un archivo PDF válido.';
      processMessage.className = 'process-message error';
      return;
    }
    currentFile = file;
    selectedFile.textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB`;
    processMessage.textContent = '';
    processMessage.className = 'process-message';
    updateProcessButton();
  }

  selectPdfBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    pdfInput.click();
  });
  dropZone?.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    pdfInput.click();
  });
  dropZone?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      pdfInput.click();
    }
  });
  pdfInput?.addEventListener('change', () => setFile(pdfInput.files?.[0]));

  ['dragenter', 'dragover'].forEach(type => dropZone?.addEventListener(type, (event) => {
    event.preventDefault();
    dropZone.classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach(type => dropZone?.addEventListener(type, (event) => {
    event.preventDefault();
    dropZone.classList.remove('dragging');
  }));
  dropZone?.addEventListener('drop', (event) => setFile(event.dataTransfer?.files?.[0]));

  function pageToRows(items, pageNumber) {
    const rows = [];
    for (const item of items) {
      const text = String(item.str || '').trim();
      if (!text) continue;
      const x = item.transform?.[4] ?? 0;
      const y = item.transform?.[5] ?? 0;
      let row = rows.find(entry => Math.abs(entry.y - y) <= 2.2);
      if (!row) {
        row = { y, items: [], pageNumber };
        rows.push(row);
      }
      row.items.push({ x, text, width: Number(item.width || 0) });
    }

    return rows
      .sort((a, b) => b.y - a.y)
      .map(row => {
        row.items.sort((a, b) => a.x - b.x);
        return { ...row, text: row.items.map(item => item.text).join(' ') };
      });
  }

  async function extractPdf(file) {
    if (!window.pdfjsLib) throw new Error('No se pudo cargar el lector PDF del navegador.');
    const data = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data }).promise;
    const rows = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      rows.push(...pageToRows(content.items, pageNumber));
    }
    return {
      rows,
      text: rows.map(row => row.text).join('\n')
    };
  }

  function extractMetadata(text) {
    const documentMatch = text.match(/RHAC1\s*\/\s*(ING|INT)\s*\/\s*\d+/i);
    const documento = documentMatch?.[0]?.replace(/\s/g, '') || '';
    const subtipo = documentMatch?.[1]?.toUpperCase() || '';
    const tipoDocumento = subtipo === 'INT' ? 'TRANSFERENCIA INTERNA' : (subtipo === 'ING' ? 'INGRESO' : 'NO DETECTADO');
    const fecha = text.match(/Fecha\s+(\d{2}-\d{2}-\d{4}\s+\d{2}:\d{2}:\d{2})/i)?.[1] || '';
    const almacenPdf = text.match(/Almac[eé]n\s+(.+?)\s+Fecha\s+/i)?.[1]?.trim() || '';
    const responsable = text.match(/Resp\.?Almac[eé]n\s+(.+?)(?:\n|Material\s+Serie)/i)?.[1]?.trim() || '';
    const observacion = text.match(/Observaciones\s+(.+?)\s+Resp\.?Almac[eé]n/i)?.[1]?.trim() || '';
    return { documento, subtipo, tipoDocumento, fecha, almacenPdf, responsable, observacion };
  }

  function parseColombianNumber(value) {
    const raw = String(value || '').replace(/\s+/g, '').replaceAll('.', '').replace(',', '.');
    const number = Number(raw);
    return Number.isFinite(number) ? number : 0;
  }

  function cleanSerialValue(value) {
    return String(value ?? '')
      .trim()
      .replace(/[‐‑‒–—−﹘﹣－]/g, '-')
      .replace(/\s+/g, '')
      .replace(/^[,;:]+|[,;:]+$/g, '');
  }

  function serialCharacterCount(value) {
    return (cleanSerialValue(value).match(/[A-Za-z0-9]/g) || []).length;
  }

  function isValidSerial(value) {
    const serial = cleanSerialValue(value);
    return serial !== '-' && serialCharacterCount(serial) >= 5;
  }

  function findColumnLayout(rows, startIndex) {
    const pageNumber = rows[startIndex]?.pageNumber;
    // En cada página buscar su encabezado, sin tomar encabezados de otra página.
    // Los PDFs largos y algunas versiones de PDF.js pueden agrupar los encabezados.
    for (let index = startIndex - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row.pageNumber !== pageNumber) break;
      const material = row.items.find(item => /^Material$/i.test(item.text));
      const serie = row.items.find(item => /^Serie$/i.test(item.text));
      const umed = row.items.find(item => /^UMed$/i.test(item.text));
      const cantidad = row.items.find(item => /^Cantidad$/i.test(item.text));

      if (material && serie && umed && cantidad) {
        const control = row.items.find(item => /^Control$/i.test(item.text));
        const valor = row.items.find(item => /^Valor$/i.test(item.text));
        // Los encabezados están alineados al inicio de cada columna.
        // Usar puntos medios recortaba descripciones largas en documentos INT.
        const materialMax = serie.x - 6;
        const serieMin = serie.x - 6;
        const serieMax = umed.x - 6;
        const unitMin = umed.x - 6;
        const unitMax = cantidad.x - 6;
        const quantityMin = cantidad.x - 6;
        const quantityMax = control
          ? control.x - 6
          : (valor ? valor.x - 6 : cantidad.x + 95);

        return {
          materialMax,
          serieMin,
          serieMax,
          unitMin,
          unitMax,
          quantityMin,
          quantityMax
        };
      }
    }

    // Respaldo para formato RHAC1 cuando PDF.js agrupa el encabezado.
    // En el original la Serie arranca en x≈261 y UMed en x≈351.
    // El antiguo serieMin=270 descartaba todos los seriales con inicio x≈261.
    return {
      materialMax: 248,
      serieMin: 248,
      serieMax: 344,
      unitMin: 344,
      unitMax: 417,
      quantityMin: 417,
      quantityMax: 478
    };
  }

  function recoverMergedSerial(row, layout, firstHeaderText) {
    // Solo se intenta en la primera línea del material y si la columna Serie
    // no pudo extraerse. Se usa el ancho de PDF.js para descartar modelos
    // que siguen íntegramente en la columna de descripción.
    if (!row) return null;
    const candidates = [];

    row.items.filter(item => item.x < layout.serieMin).forEach(item => {
      const raw = String(item.text || '');
      const cleaned = raw
        .replace(firstHeaderText || '', '')
        .replace(/\s*Unidad(?:\s|$)/ig, ' ')
        .trim();
      const tokens = [...cleaned.matchAll(/(?:^|\s)([A-Z0-9][A-Z0-9-]{5,})(?=\s|$)/gi)];
      if (!tokens.length) return;
      const match = tokens[tokens.length - 1];
      const value = cleanSerialValue(match[1]);
      if (!isValidSerial(value) || !/\d/.test(value)) return;

      const width = Number(item.width || 0);
      const position = match.index + match[0].lastIndexOf(match[1]);
      const estimate = item.x + width * position / Math.max(1, raw.length);
      if (item.x + width < layout.serieMin - 8 || estimate < layout.serieMin - 26) return;
      candidates.push({ serial: value, estimate });
    });

    candidates.sort((a, b) => b.estimate - a.estimate);
    return candidates.length === 1 ? candidates[0].serial : null;
  }

  function extractSerialsByRow(block, layout, firstHeaderText) {
    const rowValues = [];

    block.forEach(row => {
      // El título Serie y el número de página son texto de interfaz, no equipos.
      if (/^P[aá]gina\s*:?\s*\d+/i.test(row.text) ||
          (row.items.some(item => /^Material$/i.test(item.text)) &&
           row.items.some(item => /^Serie$/i.test(item.text)))) return;
      const fragments = row.items
        .filter(item => item.x >= layout.serieMin && item.x < layout.serieMax)
        .map(item => item.text)
        .filter(Boolean);

      if (!fragments.length) return;

      // Primero unimos los fragmentos que PDF.js haya separado dentro de la misma línea.
      // PDF.js a veces entrega el serial y "Unidad" dentro del mismo fragmento
      // (ej. "148050K0102606090132Unidad"). La unidad no hace parte del serial.
      const serial = cleanSerialValue(fragments.join('').replace(/\s*Unidad\s*$/i, ''));
      if (serial && serial !== '-') rowValues.push(serial);
    });

    if (!rowValues.length) {
      const merged = recoverMergedSerial(block[0], layout, firstHeaderText);
      if (merged) rowValues.push(merged);
    }

    // Algunos PDFs parten físicamente un serial en dos renglones:
    // "002201216000-" + "42660" => "002201216000-42660".
    // Si el renglón anterior termina en guion y el siguiente es una continuación
    // alfanumérica, ambos pertenecen al mismo serial.
    const rebuilt = [];
    rowValues.forEach(value => {
      const previousIndex = rebuilt.length - 1;
      const previous = previousIndex >= 0 ? rebuilt[previousIndex] : '';

      if (
        previous &&
        /-$/.test(previous) &&
        /^[A-Z0-9]{2,32}$/i.test(value)
      ) {
        rebuilt[previousIndex] = cleanSerialValue(previous + value);
      } else {
        rebuilt.push(value);
      }
    });

    return rebuilt.filter(isValidSerial);
  }

  function extractProducts(rows) {
    const starts = [];
    const headerRegex = /\[([^/\]]+)\/([^\]]+)\]/;

    rows.forEach((row, index) => {
      const match = row.text.match(headerRegex);
      if (match) starts.push({ index, match });
    });

    const products = [];
    const issues = [];
    const notices = [];

    starts.forEach((start, position) => {
      const endIndex = position + 1 < starts.length ? starts[position + 1].index : rows.length;
      // No mezclar el último material de una página con encabezados de la siguiente.
      const currentPage = rows[start.index].pageNumber;
      const rawBlock = rows.slice(start.index, endIndex)
        .filter(row => row.pageNumber === currentPage);
      // Los pies "Página 1 de 17" no llevan dos puntos: antes se leían como seriales.
      const footerIndex = rawBlock.findIndex(row =>
        /Firma Resp\.|Firma Técnico|DOMINION COLOMBIA SAS|Calle 94A|Bogot[aá]|NIT:|P[aá]gina\s*:?\s*\d+(?:\s+de\s+\d+)?/i.test(row.text)
      );
      const block = footerIndex >= 0 ? rawBlock.slice(0, footerIndex) : rawBlock;
      if (!block.length) return;

      const first = block[0];
      const dominioPdf = start.match[1].trim();
      const codigoSapPdf = normalizeCode(start.match[2]);
      const sapResolution = resolveDocumentSap(codigoSapPdf, dominioPdf);
      const codigoSap = sapResolution.codigo_sap;
      const config = sapResolution.ambiguo ? null : catalogMap.get(codigoSap);
      const topologia = config?.topologia || 'NO CONFIGURADO';

      if (sapResolution.normalizado) {
        notices.push(`SAP normalizado por Dominion: ${codigoSapPdf} → ${codigoSap} · ${dominioPdf}.`);
      } else if (sapResolution.ambiguo) {
        issues.push(`Dominion ${dominioPdf}: está asociado a ${sapResolution.codigos.join(' / ')} y el SAP del documento ${codigoSapPdf} no permite resolverlo de forma única.`);
      }

      const firstHeaderText = start.match[0];
      const layout = findColumnLayout(rows, start.index);
      const descriptionParts = [];
      const unitParts = [];
      const quantityParts = [];

      block.forEach((row, rowIndex) => {
        row.items.forEach(item => {
          if (item.x < layout.materialMax) {
            let part = item.text;
            if (rowIndex === 0) part = part.replace(firstHeaderText, '').trim();
            if (part && !/^(Material|Serie|UMed|Cantidad|Control|Valor)$/i.test(part)) descriptionParts.push(part);
          } else if (item.x >= layout.unitMin && item.x < layout.unitMax && rowIndex === 0) {
            unitParts.push(item.text);
          } else if (item.x >= layout.quantityMin && item.x < layout.quantityMax && rowIndex === 0) {
            quantityParts.push(item.text);
          }
        });
      });

      let descripcionPdf = descriptionParts.join(' ').replace(/\s+/g, ' ').trim();

      // El PDF puede usar "(NO VALORADO)" o "(NOVALORADO)": ambos se almacenan como NOVALORADO.
      // Si no aparece esa marca, el material se almacena como VALORADO.
      const marcadoNoValorado = /\(\s*NO\s*VALORADO\s*\)/i.test(descripcionPdf);
      const lote = marcadoNoValorado ? 'NOVALORADO' : 'VALORADO';

      descripcionPdf = descripcionPdf
        .replace(/\(\s*NO\s*VALORADO\s*\)/ig, '')
        .replace(/\s+/g, ' ')
        .trim();

      const cantidad = parseColombianNumber(quantityParts.join(' '));
      const unidad = unitParts.join(' ').trim();
      const serials = extractSerialsByRow(block, layout, firstHeaderText);
      // PDF.js puede unir el último token de la descripción con el serial.
      // Una vez recuperado, nunca debe permanecer dentro de la descripción.
      if (serials.length === 1 && descripcionPdf.includes(serials[0])) {
        descripcionPdf = descripcionPdf.replace(serials[0], '').replace(/\s+/g, ' ').trim();
      }

      if (!config) {
        issues.push(`Código SAP ${codigoSap}: no existe en el catálogo de topologías.`);
      }

      const configuracionLote = (Array.isArray(config?.configuraciones) ? config.configuraciones : [])
        .find(item => normalizeTopology(item.lote) === lote);
      const dominioMaestra = configuracionLote?.dominio
        ? normalizeDominion(configuracionLote.dominio)
        : normalizeDominion(dominioPdf);

      if (config && !configuracionLote) {
        issues.push(`Código SAP ${codigoSap} / ${lote}: no tiene Código Dominion configurado en la Maestra.`);
      } else if (configuracionLote && normalizeDominion(dominioPdf) !== dominioMaestra) {
        notices.push(`Dominion normalizado por Maestra: ${dominioPdf} → ${dominioMaestra} · SAP ${codigoSap} · ${lote}.`);
      }

      const descripcion = descripcionPdf || 'SIN DESCRIPCIÓN';
      const serializado = isSerialTopology(topologia);

      if (serializado) {
        const expected = Math.max(1, Math.round(cantidad || serials.length || 1));

        if (serials.length > expected) {
          issues.push(`Código SAP ${codigoSap}: se esperaban ${expected} serial(es) y se detectaron ${serials.length}. Revisa el PDF.`);
        }

        serials.slice(0, expected).forEach((serial, serialIndex) => products.push({
          _rowId: `serial-${position}-${serialIndex}`,
          codigo_sap: codigoSap,
          dominio_pdf: dominioMaestra,
          dominio_documento: dominioPdf,
          descripcion,
          topologia,
          serial,
          cantidad: 1,
          lote,
          unidad,
          stock: '1',
          tipo: 'LIBRE',
          estado: 'Bueno'
        }));

        const missing = Math.max(0, expected - serials.length);
        for (let missingIndex = 0; missingIndex < missing; missingIndex += 1) {
          products.push({
            _rowId: `serial-${position}-missing-${missingIndex}`,
            codigo_sap: codigoSap,
            dominio_pdf: dominioPdf,
            descripcion,
            topologia,
            serial: '',
            cantidad: 1,
            lote,
            unidad,
            stock: '1',
            tipo: 'LIBRE',
            estado: 'Bueno',
            serial_manual: true
          });
        }
      } else {
        products.push({
          codigo_sap: codigoSap,
          dominio_pdf: dominioMaestra,
          dominio_documento: dominioPdf,
          descripcion,
          topologia,
          serial: '',
          cantidad,
          lote,
          unidad,
          stock: '1',
          tipo: 'LIBRE',
          estado: 'Bueno'
        });
      }
    });

    return { products, issues, notices };
  }

  function getAllocation(dominio) {
    return currentAllocations.get(normalizeCode(dominio)) || { almacen: '', ubicacion: '', segmento: '' };
  }

  function locationOptions() {
    return [
      '<option value="">Seleccionar</option>',
      ...locations.map(item => `<option value="${escapeHtml(item.ubicacion)}">${escapeHtml(item.ubicacion)}</option>`)
    ].join('');
  }

  function renderAllocations(rows) {
    const unique = new Map();

    rows.forEach(row => {
      const key = normalizeCode(row.dominio_pdf);
      if (!unique.has(key)) {
        unique.set(key, { row, cantidad: 0 });
      }
      const entry = unique.get(key);
      entry.cantidad += Number(row.cantidad || 0);
    });

    currentAllocations = new Map(
      [...unique.keys()].map(key => [key, { almacen: '', ubicacion: '', segmento: '' }])
    );

    const ubicacionOptions = locationOptions();

    allocationBody.innerHTML = [...unique.entries()].map(([dominio, entry]) => {
      const row = entry.row;
      const cantidad = Number.isInteger(entry.cantidad)
        ? entry.cantidad
        : Number(entry.cantidad || 0).toLocaleString('es-CO');

      return `
        <tr data-dominio="${escapeHtml(dominio)}">
          <td class="dominion-code">${escapeHtml(dominio)}</td>
          <td><strong>${escapeHtml(row.codigo_sap)}</strong></td>
          <td>${escapeHtml(row.descripcion)}</td>
          <td><span class="lote-pill">${escapeHtml(row.lote)}</span></td>
          <td class="allocation-quantity"><strong>${escapeHtml(cantidad)}</strong></td>
          <td>
            <select class="allocation-almacen" aria-label="Almacén para ${escapeHtml(dominio)}">
              <option value="">Seleccionar</option>
              <option value="A221">A221</option>
              <option value="U020">U020</option>
            </select>
          </td>
          <td>
            <select class="allocation-ubicacion" aria-label="Ubicación para ${escapeHtml(dominio)}">
              ${ubicacionOptions}
            </select>
          </td>
          <td class="allocation-segmento"><span class="segment-auto">—</span></td>
        </tr>`;
    }).join('');

    allocationBody.querySelectorAll('select').forEach(control => {
      control.addEventListener('change', handleAllocationChange);
    });
  }

  function handleAllocationChange(event) {
    const tr = event.target.closest('tr[data-dominio]');
    if (!tr) return;

    const dominio = tr.dataset.dominio;
    const almacen = tr.querySelector('.allocation-almacen')?.value || '';
    const ubicacion = tr.querySelector('.allocation-ubicacion')?.value || '';
    const segmento = ubicacion ? (locationMap.get(normalizeCode(ubicacion)) || '') : '';

    currentAllocations.set(dominio, { almacen, ubicacion, segmento });

    const segmentCell = tr.querySelector('.allocation-segmento');
    if (segmentCell) {
      segmentCell.innerHTML = `<span class="segment-auto${segmento ? ' ready' : ''}">${escapeHtml(segmento || '—')}</span>`;
    }

    validateRegistration();
  }

  function renderDetail(rows) {
    const body = document.getElementById('detailBody');
    body.innerHTML = rows.map(row => {
      const top = normalizeTopology(row.topologia);
      const topClass = top.includes('SIN PERFIL') ? 'saldo' : (top.includes('CON PERFIL') ? 'serial' : 'review');
      const cantidad = Number.isInteger(row.cantidad) ? row.cantidad : Number(row.cantidad || 0).toLocaleString('es-CO');
      return `
        <tr>
          <td class="dominion-code">${escapeHtml(row.dominio_pdf)}</td>
          <td><strong>${escapeHtml(row.codigo_sap)}</strong></td>
          <td>${escapeHtml(row.descripcion)}</td>
          <td><span class="topology-pill ${topClass}">${escapeHtml(row.topologia)}</span></td>
          <td>${escapeHtml(row.serial || '—')}</td>
          <td>${escapeHtml(cantidad)}</td>
        </tr>`;
    }).join('');
  }

  function unresolvedSerialRows() {
    return currentRows.filter(row => isSerialTopology(row.topologia) && !isValidSerial(row.serial));
  }

  function updateReviewCounter() {
    document.getElementById('countRevisar').textContent = blockingIssues.length + unresolvedSerialRows().length;
  }

  function renderReview(issues, notices) {
    blockingIssues = issues;
    const card = document.getElementById('reviewCard');
    const list = document.getElementById('reviewList');
    const missingRows = unresolvedSerialRows();
    const all = [
      ...issues.map(text => ({ text, blocking: true })),
      ...notices.map(text => ({ text, blocking: false }))
    ];

    if (!all.length && !missingRows.length) {
      card.hidden = true;
      list.innerHTML = '';
      updateReviewCounter();
      return;
    }

    const staticItems = all.map(item => `
      <div class="review-item">
        <strong>${item.blocking ? 'Bloqueo' : 'Aviso'}:</strong>
        ${escapeHtml(item.text)}
      </div>`).join('');

    const corrections = missingRows.length ? `
      <div class="serial-corrections">
        <div class="serial-corrections-title">
          <strong>Seriales pendientes de completar</strong>
          <span>El serial debe contener al menos 5 dígitos o caracteres.</span>
        </div>
        ${missingRows.map(row => `
          <div class="serial-correction-row" data-row-id="${escapeHtml(row._rowId || '')}">
            <div><span>Dominion</span><strong>${escapeHtml(row.dominio_pdf)}</strong></div>
            <div><span>Código SAP</span><strong>${escapeHtml(row.codigo_sap)}</strong></div>
            <div class="serial-correction-description"><span>Descripción</span><strong>${escapeHtml(row.descripcion)}</strong></div>
            <label>
              <span>Serial *</span>
              <input class="serial-fix-input invalid" type="text" autocomplete="off"
                placeholder="Ingresar serial" value="${escapeHtml(row.serial || '')}">
            </label>
          </div>`).join('')}
      </div>` : '';

    list.innerHTML = staticItems + corrections;
    card.hidden = false;
    updateReviewCounter();

    list.querySelectorAll('.serial-fix-input').forEach(input => {
      input.addEventListener('input', handleSerialCorrection);
      input.addEventListener('change', () => {
        if (isValidSerial(input.value)) renderReview(blockingIssues, notices);
      });
    });
  }

  function handleSerialCorrection(event) {
    const rowElement = event.target.closest('[data-row-id]');
    const row = currentRows.find(item => item._rowId === rowElement?.dataset.rowId);
    if (!row) return;

    row.serial = cleanSerialValue(event.target.value);
    const valid = isValidSerial(row.serial);
    event.target.classList.toggle('invalid', !valid);
    event.target.classList.toggle('corrected', valid);

    renderDetail(currentRows);
    updateReviewCounter();
    validateRegistration();
  }

  function renderResults(metadata, parsed) {
    currentMetadata = { ...metadata };
    ingresoRegistrado = false;
    document.getElementById('metaDocumento').textContent = metadata.documento || 'No detectado';
    document.getElementById('metaTipoDocumento').textContent = metadata.tipoDocumento || 'No detectado';
    document.getElementById('metaFecha').textContent = metadata.fecha || 'No detectada';
    document.getElementById('metaAlmacenPdf').textContent = metadata.almacenPdf || 'No detectado';
    document.getElementById('metaResponsable').textContent = metadata.responsable || 'No detectado';
    document.getElementById('metaObservacion').textContent = metadata.observacion || 'Sin observación';

    const serializados = parsed.products.filter(row => isSerialTopology(row.topologia)).length;
    const noSerializados = parsed.products.filter(row => normalizeTopology(row.topologia).includes('SIN PERFIL')).length;
    document.getElementById('countSerializados').textContent = serializados;
    document.getElementById('countNoSerializados').textContent = noSerializados;
    currentRows = parsed.products;
    document.getElementById('countRevisar').textContent =
      parsed.issues.length + currentRows.filter(row => isSerialTopology(row.topologia) && !isValidSerial(row.serial)).length;
    renderAllocations(currentRows);
    renderDetail(currentRows);
    renderReview(parsed.issues, parsed.notices);
    resultsSection.hidden = false;
    validateRegistration();
    resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function validateRegistration() {
    if (resultsSection.hidden) return;

    const bar = document.querySelector('.register-bar');
    const title = document.getElementById('registerTitle');
    const help = document.getElementById('registerHelp');

    if (ingresoRegistrado) {
      registerBtn.disabled = true;
      bar.classList.remove('error');
      bar.classList.add('ready');
      title.textContent = 'Ingreso registrado';
      help.textContent = 'La información ya fue almacenada en la base de datos.';
      return;
    }


    let pending = 0;

    allocationBody.querySelectorAll('tr[data-dominio]').forEach(tr => {
      const almacenSelect = tr.querySelector('.allocation-almacen');
      const ubicacionSelect = tr.querySelector('.allocation-ubicacion');
      const missingAlmacen = !almacenSelect?.value;
      const missingUbicacion = !ubicacionSelect?.value;
      const allocation = getAllocation(tr.dataset.dominio);
      const missingSegmento = Boolean(ubicacionSelect?.value) && !allocation.segmento;

      almacenSelect?.classList.toggle('invalid', missingAlmacen);
      ubicacionSelect?.classList.toggle('invalid', missingUbicacion || missingSegmento);

      if (missingAlmacen) pending += 1;
      if (missingUbicacion || missingSegmento) pending += 1;
    });

    if (pending) {
      registerBtn.disabled = true;
      bar.classList.remove('ready', 'error');
      title.textContent = 'Faltan datos obligatorios';
      help.textContent = 'Completa el Almacén y la Ubicación de cada Código Dominion.';
      return;
    }

    const serialesPendientes = unresolvedSerialRows().length;
    if (blockingIssues.length || serialesPendientes) {
      registerBtn.disabled = true;
      bar.classList.remove('ready', 'error');
      title.textContent = 'El ingreso requiere revisión';
      help.textContent = serialesPendientes
        ? `Completa ${serialesPendientes} serial(es) pendiente(s) antes de registrar.`
        : 'Resuelve los bloqueos indicados antes de registrar.';
      return;
    }

    registerBtn.disabled = false;
    bar.classList.remove('error');
    bar.classList.add('ready');
    title.textContent = 'Ingreso listo para registrar';
    help.textContent = 'Todos los destinos están completos y el PDF superó las validaciones.';
  }

  processPdfBtn?.addEventListener('click', async () => {
    if (!currentFile) return;
    processPdfBtn.disabled = true;
    processPdfBtn.textContent = 'Procesando…';
    processMessage.textContent = 'Leyendo PDF y validando la topología de cada Código SAP…';
    processMessage.className = 'process-message';

    try {
      const extracted = await extractPdf(currentFile);
      const metadata = extractMetadata(extracted.text);
      const parsed = extractProducts(extracted.rows);
      if (!parsed.products.length) throw new Error('No se detectaron materiales en el PDF.');

      renderResults(metadata, parsed);

      const serialesPendientes = parsed.products.filter(
        row => isSerialTopology(row.topologia) && !isValidSerial(row.serial)
      ).length;

      if (parsed.issues.length || serialesPendientes) {
        const partes = [];
        if (parsed.issues.length) partes.push(`${parsed.issues.length} bloqueo(s)`);
        if (serialesPendientes) partes.push(`${serialesPendientes} serial(es) pendiente(s)`);
        processMessage.textContent = `PDF procesado con ${partes.join(' y ')}. Corrige la revisión requerida antes de registrar.`;
        processMessage.className = 'process-message error';
      } else {
        processMessage.textContent = `PDF procesado correctamente · ${metadata.tipoDocumento === 'TRANSFERENCIA INTERNA' ? 'Transferencia interna · ' : ''}${parsed.products.length} registro(s) preparados. Completa los datos obligatorios.`;
        processMessage.className = 'process-message success';
      }
    } catch (error) {
      console.error(error);
      processMessage.textContent = error?.message || 'No fue posible procesar el PDF.';
      processMessage.className = 'process-message error';
      resultsSection.hidden = true;
    } finally {
      processPdfBtn.innerHTML = 'Procesar PDF <span>→</span>';
      updateProcessButton();
    }
  });

  registerBtn?.addEventListener('click', async () => {
    validateRegistration();
    if (registerBtn.disabled) return;

    const supabase = window.sigloSupabase;
    if (!supabase) {
      processMessage.textContent = 'No fue posible conectar con la base de datos.';
      processMessage.className = 'process-message error';
      return;
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      processMessage.textContent = 'Tu sesión expiró. Inicia sesión nuevamente antes de registrar el ingreso.';
      processMessage.className = 'process-message error';
      setTimeout(() => window.location.replace('index.html'), 1400);
      return;
    }

    const items = currentRows.map(row => {
      const destino = getAllocation(row.dominio_pdf);
      return {
        codigo_sap: row.codigo_sap,
        dominio_pdf: row.dominio_pdf,
        descripcion: row.descripcion,
        topologia: row.topologia,
        serial: row.serial || null,
        cantidad: Number(row.cantidad || 0),
        lote: row.lote,
        centro: 'C903',
        almacen: destino.almacen,
        ubicacion: destino.ubicacion,
        segmento: destino.segmento,
        stock: 1,
        tipo: 'LIBRE',
        estado: 'Bueno'
      };
    });

    const payload = {
      documento: currentMetadata.documento || '',
      fecha: currentMetadata.fecha || null,
      almacen_pdf: currentMetadata.almacenPdf || null,
      responsable_almacen: currentMetadata.responsable || null,
      observacion: currentMetadata.subtipo === 'INT'
        ? ['Transferencia interna recibida', currentMetadata.observacion].filter(Boolean).join(' · ')
        : (currentMetadata.observacion || null),
      items
    };

    const oldText = registerBtn.innerHTML;
    registerBtn.disabled = true;
    registerBtn.innerHTML = 'Registrando…';
    processMessage.textContent = 'Guardando ingreso en la base de datos de SIGLO…';
    processMessage.className = 'process-message';

    const { data, error } = await supabase.rpc('registrar_ingreso', {
      p_payload: payload
    });

    if (error) {
      console.error('Error registrando ingreso', error);
      const dbMessage = error.message || 'No fue posible registrar el ingreso.';
      const registerBar = document.querySelector('.register-bar');
      const registerTitle = document.getElementById('registerTitle');
      const registerHelp = document.getElementById('registerHelp');

      registerBtn.innerHTML = oldText;
      ingresoRegistrado = false;
      processMessage.textContent = '';
      processMessage.className = 'process-message';

      validateRegistration();

      registerBar?.classList.remove('ready');
      registerBar?.classList.add('error');
      if (registerTitle) registerTitle.textContent = 'No se pudo registrar el ingreso';
      if (registerHelp) registerHelp.textContent = dbMessage;

      registerBar?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    ingresoRegistrado = true;
    registerBtn.innerHTML = 'Registrado ✓';
    processMessage.textContent =
      `Ingreso ${data?.documento || payload.documento} registrado correctamente · ` +
      `${data?.movimientos ?? items.length} movimiento(s) guardado(s).`;
    processMessage.className = 'process-message success';
    validateRegistration();
  });

  clearBtn?.addEventListener('click', () => {
    currentFile = null;
    currentRows = [];
    currentMetadata = {};
    blockingIssues = [];
    ingresoRegistrado = false;
    pdfInput.value = '';
    selectedFile.textContent = 'Ningún archivo seleccionado';
    processMessage.textContent = '';
    processMessage.className = 'process-message';
    resultsSection.hidden = true;
    currentAllocations = new Map();
    if (allocationBody) allocationBody.innerHTML = '';
    updateProcessButton();
    dropZone.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  loadCatalog();
});