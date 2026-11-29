'use strict';
/* Interfaccia: schede, elenchi, finestra di studio, allegati, impostazioni. */

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k !== null && k !== undefined));
  return n;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast'); if (!t) return;
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}

/* ---------- Markdown + formule ---------- */
function rich(text) {
  const { src, math } = hideMath(text);
  const html = DOMPurify.sanitize(marked.parse(src), { FORBID_TAGS: ['img', 'style', 'form', 'input', 'iframe'], FORBID_ATTR: ['style'] });
  const box = el('div'); box.innerHTML = html.replace(/@@M(\d+)@@/g, (m, i) => math[i] ? katex.renderToString(math[i].tex, { displayMode: math[i].display, throwOnError: false, trust: false }) : m);
  box.querySelectorAll('a').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
  return box;
}

/* ---------- Finestra di studio ---------- */
function openSheet(title, ...nodes) {
  $('#sheet').classList.remove('doc');
  $('#sheet-title').textContent = title;
  $('#sheet-body').replaceChildren(...nodes);
  $('#sheet').hidden = false;
  $('#sheet-body').scrollTop = 0;
}
const showText = (title, text) => openSheet(title, rich(text));
$('#sheet-close').onclick = () => { $('#sheet').hidden = true; };
$('#sheet-print').onclick = () => window.print();

/* ---------- Documenti e fonti ---------- */
const sourceList = sources => el('ol', {}, ...sources.filter(s => webLink(s.url)).map(s => el('li', {}, el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', textContent: s.title }))));
// I suggerimenti di Google vanno mostrati così come arrivano: in un riquadro isolato, senza script.
function searchWidget(html) {
  if (!html) return null;
  const f = el('iframe', { className: 'search-widget no-print', title: 'Ricerche suggerite da Google' });
  f.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
  f.srcdoc = html.replace(/<a /g, '<a target="_blank" rel="noopener" ');
  return f;
}
function addSources(query, r) {
  if (!r.sources?.length) return;
  const b = el('button', { className: 'btn ghost', textContent: `Fonti della ricerca (${r.engine})` });
  b.onclick = () => openSheet(query, sourceList(r.sources), ...(r.widget ? [searchWidget(r.widget)] : []));
  pushAction(b);
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function showDoc(doc) {
  const word = el('button', { className: 'btn', textContent: 'Word', onclick: () => { try { download(docxBlob(doc), fileName(doc)); } catch { toast('Non riesco a creare il file Word.'); } } });
  const pdf = el('button', { className: 'btn', textContent: 'PDF / Stampa', onclick: () => window.print() });
  const row = el('div', { className: 'row no-print' }, word, pdf);
  if (navigator.canShare?.({ files: [new File([''], 'a.docx', { type: DOCX_TYPE })] }))
    row.append(el('button', { className: 'btn ghost', textContent: 'Condividi / Salva su File', onclick: async () => {
      try { await navigator.share({ files: [new File([docxBlob(doc)], fileName(doc), { type: DOCX_TYPE })] }); }
      catch (e) { if (e.name !== 'AbortError') toast('Condivisione non riuscita: usa il pulsante Word.'); }
    } }));
  const article = rich(docMarkdown(doc)); article.className = 'document';
  article.querySelectorAll('blockquote').forEach(q => { const kind = boxKind(q); if (kind) q.dataset.box = kind; });
  openSheet('Documento', row, ...(doc.warnings || []).map(w => el('p', { className: 'warning no-print', textContent: w })), article,
    ...[searchWidget(doc.widget)].filter(Boolean));
  $('#sheet').classList.add('doc');
}
// Il nome del PDF salvato segue il titolo della pagina.
addEventListener('beforeprint', () => { const h = $('#sheet.doc:not([hidden]) .document h1'); if (h) document.title = h.textContent; });
addEventListener('afterprint', () => { document.title = 'Jarvis'; });

function docStatus(text, working = false) { $('#doc-status').textContent = text; $('#doc-create').disabled = working; }
function docReady(doc) {
  window.wake?.();
  if ($('#sheet').hidden) showDoc(doc);
  else pushAction(el('button', { className: 'btn', textContent: `Apri «${doc.title}»`, onclick: () => showDoc(doc) }));
  caption('sys', `Documento pronto: «${doc.title}». Lo trovi in Documenti.`);
  window.tellVoice?.(`[Il documento «${doc.title}» è pronto, salvato nella scheda Documenti. ${doc.warnings.join(' ')} Avvisa in poche parole.]`);
}
function docFailed(e) {
  toast(e.message); caption('sys', `Documento non creato: ${e.message}`);
  window.tellVoice?.(`[La creazione del documento è fallita: ${e.message} Dillo in poche parole.]`);
}

function showQuiz(qs, i = 0, score = 0) {
  if (i >= qs.length) return openSheet('Risultato', el('p', { textContent: `${score} su ${qs.length} corrette.` }));
  const q = qs[i], buttons = [];
  const after = el('div');
  q.options.forEach((o, k) => {
    const b = el('button', { className: 'option' }, rich(o));
    b.onclick = () => {
      buttons.forEach(x => { x.disabled = true; });
      buttons[q.correct].classList.add('right');
      if (k !== q.correct) b.classList.add('wrong');
      const next = el('button', { className: 'btn', textContent: i + 1 < qs.length ? 'Avanti' : 'Vedi risultato' });
      next.onclick = () => showQuiz(qs, i + 1, score + (k === q.correct ? 1 : 0));
      after.append(rich(q.why || ''), next);
    };
    buttons.push(b);
  });
  openSheet(`Domanda ${i + 1} di ${qs.length}`, rich(q.question), ...buttons, after);
}

// Ripetizione dilazionata: chi sa la carta la rivede dopo 1, 3, 7, 14, 30 giorni.
const GAPS = [1, 3, 7, 14, 30];
function grade(card, known) {
  const d = new Date(isoDay() + 'T12:00');
  if (known) { d.setDate(d.getDate() + GAPS[Math.min(card.box, GAPS.length - 1)]); card.box++; } else card.box = 0;
  card.due = isoDay(d);
}

function showCards(deck, queue = deck.cards.filter(c => c.due <= isoDay())) {
  if (!queue.length) return openSheet(deck.name, el('p', { textContent: 'Per oggi hai finito questo mazzo.' }));
  const card = queue[0]; let back = false;
  const face = el('button', { className: 'flash' }, rich(card.front));
  const row = el('div', { className: 'row' });
  face.onclick = () => {
    back = !back; face.replaceChildren(rich(back ? card.back : card.front));
    if (back && !row.children.length) for (const [label, ok, cls] of [['Da rivedere', false, 'btn ghost'], ['La sapevo', true, 'btn']]) {
      const b = el('button', { className: cls, textContent: label });
      b.onclick = () => { grade(card, ok); save(); showCards(deck, ok ? queue.slice(1) : [...queue.slice(1), card]); };
      row.append(b);
    }
  };
  openSheet(`${deck.name} · ${queue.length} da fare`, face, el('p', { className: 'muted', textContent: 'Tocca la carta per girarla.' }), row);
}

/* ---------- Pulsanti azione ---------- */
function pushAction(node) { const a = $('#actions'); a.prepend(node); while (a.children.length > 3) a.lastChild.remove(); goTab('home'); }
function addAction(label, url) {
  const a = el('a', { className: 'btn', textContent: label, href: url });
  if (url.startsWith('http')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  a.onclick = () => setTimeout(() => a.remove(), 500);
  pushAction(a);
}
function calendarLink(e, label) {
  const a = el('a', { className: 'btn ghost', textContent: label, download: 'impegno.ics' });
  a.href = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(icsFile(e));
  return a;
}
const addCalendarButton = e => pushAction(calendarLink(e, `Salva «${e.title}» nel Calendario`));

/* ---------- Elenchi ---------- */
function item(text, { check, checked, remove, extra } = {}) {
  const li = el('li', { className: checked ? 'done' : '' });
  if (check) li.append(el('input', { type: 'checkbox', checked: !!checked, onchange: check }));
  li.append(el('span', { textContent: text }));
  if (extra) li.append(extra);
  if (remove) li.append(el('button', { textContent: '✕', ariaLabel: 'Elimina', onclick: remove }));
  return li;
}
const del = (key, id) => () => { db[key] = db[key].filter(x => x.id !== id); save(); };
const fill = (sel, nodes, empty) => $(sel).replaceChildren(...(nodes.length ? nodes : [el('li', { className: 'muted', textContent: empty })]));

function render() {
  const today = isoDay();
  fill('#todos', db.todos.map(t => item(t.text, { check: () => { t.done = !t.done; save(); }, checked: t.done, remove: del('todos', t.id) })), 'Niente in lista.');
  fill('#events', db.events.filter(e => e.date >= today).sort(byWhen).map(e => item(`${niceDate(e.date)} ${e.start || ''} · ${e.title}`, { remove: del('events', e.id), extra: calendarLink(e, 'Calendario') })), 'Nessun impegno.');
  const shifts = db.shifts.filter(s => s.date >= today).sort(byWhen);
  fill('#shifts', shifts.map(s => item(`${niceDate(s.date)} · ${s.start}–${s.end} (${shiftHours(s).toLocaleString('it-IT')} h)`, { remove: del('shifts', s.id) })), 'Nessun turno in programma.');
  const month = db.shifts.filter(s => s.date.startsWith(today.slice(0, 7))).reduce((n, s) => n + shiftHours(s), 0);
  $('#shift-total').textContent = `Ore in calendario questo mese: ${month.toLocaleString('it-IT', { maximumFractionDigits: 2 })}`;
  fill('#exams', [...db.exams].sort(byWhen).map(e => item(`${e.name} · ${niceDate(e.date)} · ${daysTo(e.date) >= 0 ? `tra ${daysTo(e.date)} giorni` : 'passato'}${e.topics ? ' · ' + e.topics : ''}`, { remove: del('exams', e.id) })), 'Nessun esame.');
  $('#plan').replaceChildren(...db.plan.filter(d => d.date >= today).flatMap(d => [el('h3', { textContent: niceDate(d.date) }),
    el('ul', { className: 'list' }, ...d.tasks.map(t => item(`${t.exam}: ${t.task} (${t.hours} h)`, { checked: t.done, check: () => { t.done = !t.done; save(); } })))]));
  fill('#decks', db.decks.map(d => {
    const due = d.cards.filter(c => c.due <= today).length;
    const open = el('button', { className: 'btn ghost', textContent: due ? `Ripassa (${due})` : 'In pari', disabled: !due, onclick: () => showCards(d) });
    return item(d.name, { extra: open, remove: () => { if (confirm(`Eliminare il mazzo «${d.name}»?`)) del('decks', d.id)(); } });
  }), 'Nessun mazzo: creane uno con «Flashcard».');
  fill('#docs', db.docs.map(d => item(`${d.title} · ${niceDate(d.created)}`, {
    extra: el('button', { className: 'btn ghost', textContent: 'Apri', onclick: () => showDoc(d) }),
    remove: () => { if (confirm(`Eliminare il documento «${d.title}»?`)) del('docs', d.id)(); } })), 'Ancora nessun documento.');
  $('#doc-engine').textContent = db.settings.searchKey ? 'Ricerca: tutto il web (Tavily).'
    : 'Senza chiave Tavily la ricerca può limitarsi a Wikipedia: la aggiungi in Imposta.';
  fill('#memory', db.memory.map(m => item(m.text, { remove: del('memory', m.id) })), 'Jarvis non ha ancora nulla da ricordare.');

  const block = (title, lines) => [el('h3', { textContent: title }), ...(lines.length ? lines : ['—']).map(l => el('p', { textContent: l }))];
  const next = [...db.exams].filter(e => e.date >= today).sort(byWhen).slice(0, 3);
  $('#today').replaceChildren(
    ...block('Oggi', [...db.shifts.filter(s => s.date === today).map(s => `Lavoro ${s.start}–${s.end}`), ...db.events.filter(e => e.date === today).sort(byWhen).map(e => `${e.start} ${e.title}`)]),
    ...block('Studio di oggi', (db.plan.find(d => d.date === today)?.tasks || []).filter(t => !t.done).map(t => `${t.exam}: ${t.task}`)),
    ...block('Da fare', db.todos.filter(t => !t.done).slice(0, 6).map(t => t.text)),
    ...block('Esami', next.map(e => `${e.name}: −${daysTo(e.date)} giorni`)));
}

/* ---------- Schede ---------- */
function goTab(name) {
  $$('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-' + name));
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  if (name === 'day') refreshWeather();
}
$$('#nav button').forEach(b => { b.onclick = () => goTab(b.dataset.tab); });

async function refreshWeather() {
  const box = $('#weather');
  if (!db.settings.city) { box.textContent = 'Imposta la città nelle impostazioni.'; return; }
  box.textContent = 'Carico…';
  try {
    const w = await weather();
    box.replaceChildren(el('p', { textContent: `${w.citta}: ${w.ora.gradi}° ${w.ora.cielo}` }),
      ...w.giorni.map(g => el('p', { textContent: `${niceDate(g.data)} · ${g.cielo} · ${g.min}°/${g.max}° · pioggia ${g.pioggia_percento ?? '–'}%` })),
      el('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener', className: 'muted', textContent: 'Dati: Open-Meteo' }));
  } catch (e) { box.textContent = e.message || 'Meteo non disponibile.'; }
}

/* ---------- Moduli ---------- */
function onForm(sel, add) {
  $(sel).onsubmit = ev => { ev.preventDefault(); add(Object.fromEntries(new FormData(ev.target))); ev.target.reset(); save(); };
}
onForm('#todo-form', f => db.todos.push({ id: uid(), text: f.text.trim(), done: false }));
onForm('#event-form', f => db.events.push({ id: uid(), ...f }));
onForm('#shift-form', f => db.shifts.push({ id: uid(), ...f }));
onForm('#exam-form', f => db.exams.push({ id: uid(), ...f }));
$('#hours').onchange = e => { db.hours = Math.min(14, Math.max(.5, Number(e.target.value) || 3)); e.target.value = db.hours; save(); };

async function busy(button, work) {
  const label = button.textContent; button.disabled = true; button.textContent = 'Un momento…';
  try { await work(); } catch (e) { toast(e.message); }
  finally { button.disabled = false; button.textContent = label; }
}
$('#plan-btn').onclick = e => busy(e.target, makePlan);
$$('[data-study]').forEach(b => { b.onclick = () => busy(b, async () => {
  const topic = $('#topic').value.trim(), kind = b.dataset.study;
  if (kind === 'quiz') return showQuiz(await makeQuiz(topic));
  if (kind === 'cards') return showCards(await makeCards(topic));
  const about = subject(topic);
  showText(kind === 'explain' ? 'Spiegazione' : 'Esercizio', await ask(kind === 'explain'
    ? `Spiega passo passo, con un esempio svolto, il contenuto ${about}. Se è un esercizio, risolvilo motivando ogni passaggio.`
    : `Proponi un esercizio da esame ${about}. Dai solo il testo, poi in fondo sotto il titolo "Soluzione" lo svolgimento.`));
}); });

$('#doc-form').onsubmit = ev => {
  ev.preventDefault();
  const f = ev.target.elements;
  try { startDoc({ request: f.request.value, type: f.type.value, web: f.web.checked }); }
  catch (e) { toast(e.message); }
};

/* ---------- Allegati ---------- */
const MAX_FILE = 14 * 1024 * 1024;
const toBase64 = blob => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => ko(new Error('File non leggibile.')); r.readAsDataURL(blob); });

async function shrink(file) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, 1800 / Math.max(img.width, img.height));
  const c = el('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise(ok => c.toBlob(ok, 'image/jpeg', .85));
}

function showAttachment() {
  $$('.attach-chip').forEach(chip => {
    chip.hidden = !attachment;
    if (attachment) chip.replaceChildren(el('span', { textContent: '📎 ' + attachment.name }), el('button', { type: 'button', textContent: 'togli', onclick: () => { attachment = null; showAttachment(); } }));
  });
}
$$('.file-in').forEach(input => { input.onchange = async () => {
  const file = input.files[0]; input.value = ''; if (!file) return;
  try {
    let blob = file, mimeType = file.type;
    if (file.type.startsWith('image/')) { blob = await shrink(file); mimeType = 'image/jpeg'; }
    else if (file.type !== 'application/pdf') throw new Error('Carica un\'immagine o un PDF.');
    if (blob.size > MAX_FILE) throw new Error('File troppo grande (massimo 14 MB).');
    attachment = { name: file.name, mimeType, data: await toBase64(blob) };
    showAttachment(); toast('File pronto.');
    window.onAttachment?.();
  } catch (e) { toast(e.message || 'File non leggibile.'); }
}; });

/* ---------- Conversazione scritta ---------- */
function caption(who, text) {
  const box = $('#captions');
  const m = el('div', { className: 'msg ' + who, textContent: text });
  box.append(m); while (box.children.length > 40) box.firstChild.remove();
  box.scrollTop = box.scrollHeight; return m;
}
$('#ask').onsubmit = async ev => {
  ev.preventDefault();
  const input = $('#ask-text'), text = input.value.trim(); if (!text) return;
  input.value = ''; caption('me', text);
  if (window.sendToVoice?.(text)) return;
  const wait = caption('sys', 'Sto pensando…');
  input.disabled = true;
  try { const r = await textChat(text); if (r) caption('jarvis', r.replace(/\*\*/g, '')); }
  catch (e) { caption('sys', e.message); }
  finally { wait.remove(); input.disabled = false; }
};

/* ---------- Guida alle azioni ---------- */
function renderStandard() {
  const names = shortcutNames();
  const open = new Set($$('#standard details[open]').map(d => d.dataset.key));
  $('#standard').replaceChildren(...Object.entries(STANDARD).map(([key, a]) => {
    const done = el('input', { type: 'checkbox', checked: names.includes(a.name), onchange: e => {
      const rest = shortcutNames().filter(n => n !== a.name);
      db.settings.shortcuts = (e.target.checked ? [...rest, a.name] : rest).join('\n');
      $('#settings').elements.shortcuts.value = db.settings.shortcuts; save(); renderStandard();
    } });
    const test = el('a', { className: 'btn ghost', textContent: 'Prova', onclick: ev => {
      if (key !== 'musica') { ev.currentTarget.href = shortcutURL(a.name, sampleInput(key)); return; }
      const playlist = prompt('Nome di una tua playlist:')?.trim();
      if (playlist) ev.currentTarget.href = shortcutURL(a.name, playlist); else ev.preventDefault();
    }, href: shortcutURL(a.name, sampleInput(key)) });
    const box = el('details', { open: open.has(key) }, el('summary', { textContent: `${names.includes(a.name) ? '✓ ' : ''}${a.title} · «${a.name}»` }),
      el('ol', {}, ...a.steps.map(t => el('li', { textContent: t }))),
      el('div', { className: 'row' }, el('label', { className: 'check' }, done, 'Creato'), test));
    box.dataset.key = key; return box;
  }));
}

/* ---------- Impostazioni e backup ---------- */
function loadSettings() {
  for (const [k, v] of Object.entries(db.settings)) { const f = $('#settings').elements[k]; if (f) f.value = v; }
  $('#hours').value = db.hours;
  $('#own-url').textContent = location.origin + location.pathname;
  renderStandard();
}
function readSettings() {
  const f = Object.fromEntries(new FormData($('#settings')));
  Object.assign(db.settings, f, { key: f.key.trim(), searchKey: f.searchKey.trim() });
  const d = DEFAULTS().settings;
  for (const k of ['liveModel', 'textModels']) if (!db.settings[k].trim()) db.settings[k] = d[k];
  save(); loadSettings();
}
$('#settings').onsubmit = ev => { ev.preventDefault(); readSettings(); $('#settings-msg').textContent = 'Salvato.'; };
$('#test-key').onclick = e => busy(e.target, async () => {
  readSettings(); const msg = $('#settings-msg'); msg.textContent = '';
  try { await gemini({ contents: [{ role: 'user', parts: [{ text: 'Rispondi solo: ok' }] }] }); msg.textContent = 'La chiave funziona.'; }
  catch (err) { msg.textContent = err.message; }
});
$('#test-search').onclick = e => busy(e.target, async () => {
  readSettings(); const msg = $('#settings-msg'); msg.textContent = '';
  if (!db.settings.searchKey) { msg.textContent = 'Inserisci prima la chiave Tavily.'; return; }
  try { await tavily('notizie di oggi'); msg.textContent = 'La ricerca web funziona.'; }
  catch (err) { msg.textContent = err.message; }
});
$('#export').onclick = () => {
  const copy = { ...db, settings: { ...db.settings, key: '', searchKey: '' } }; // il backup non contiene le chiavi
  const url = URL.createObjectURL(new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' }));
  el('a', { href: url, download: `jarvis-backup-${isoDay()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
$('#import').onchange = async ev => {
  const file = ev.target.files[0]; ev.target.value = ''; if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    if (!raw || !Array.isArray(raw.todos) || !raw.settings) throw new Error();
    if (!confirm('Sostituire i dati attuali con quelli del backup?')) return;
    const { key, searchKey } = db.settings; db = normalize(raw); Object.assign(db.settings, { key, searchKey });
    // scarta le voci rovinate
    db.events = db.events.filter(e => validDate(e.date)); db.exams = db.exams.filter(e => validDate(e.date));
    db.shifts = db.shifts.filter(s => validDate(s.date) && validTime(s.start) && validTime(s.end));
    db.plan = db.plan.filter(d => validDate(d.date) && Array.isArray(d.tasks)); db.decks = db.decks.filter(d => Array.isArray(d.cards));
    db.docs = db.docs.filter(d => typeof d.title === 'string' && typeof d.body === 'string' && validDate(d.created) && Array.isArray(d.sources) && d.sources.every(x => x && typeof x === 'object'))
      .map(d => ({ ...d, warnings: Array.isArray(d.warnings) ? d.warnings : [], widget: typeof d.widget === 'string' ? d.widget : '' }));
    save(); loadSettings(); showAlways(); toast('Backup importato.');
  } catch { toast('Questo file non è un backup di Jarvis.'); }
};
$('#wipe').onclick = () => {
  if (!confirm('Cancellare tutti i dati di Jarvis da questo iPad, chiavi comprese?')) return;
  localStorage.removeItem(STORE_KEY); location.reload();
};

function tick() { $('#clock').textContent = new Date().toLocaleString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).toUpperCase(); }
let lastDay = isoDay();
setInterval(() => { tick(); if (isoDay() !== lastDay) { lastDay = isoDay(); render(); } }, 15000);
tick(); loadSettings(); render();
if (!db.settings.key) caption('sys', 'Per iniziare inserisci la tua chiave Gemini in «Imposta».');
