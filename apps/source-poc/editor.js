const source = document.querySelector('#source');
const status = document.querySelector('#status');
const save = document.querySelector('#save');
const reload = document.querySelector('#reload');
let version;
let savedContent;
let busy = false;
let uncertain = false;
let saveTimer;

function hasChanges() {
  return version !== undefined && source.value !== savedContent;
}

function canSave() {
  return !busy && !uncertain && hasChanges();
}

function scheduleSave() {
  clearTimeout(saveTimer);
  if (canSave()) saveTimer = setTimeout(saveSource, 750);
}

function controls() {
  save.disabled = !canSave();
  reload.disabled = busy;
}

function report(snapshot) {
  status.textContent = snapshot.materialized
    ? `Saved v${version} · materialized for Slidev. Preview updates through HMR.`
    : `Saved v${version}, but materialization failed. Automatic refresh will retry the preview update.`;
}

async function load(automatic = false) {
  if (busy || (automatic && (uncertain || hasChanges()))) return;
  if (hasChanges() && !confirm('Discard your unsaved changes and load the saved source?')) return;
  clearTimeout(saveTimer);
  const content = source.value;
  busy = true;
  controls();
  try {
    const response = await fetch('/api/source');
    const snapshot = await response.json();
    if (!response.ok) throw new Error(snapshot.error);
    // A refresh must not replace edits typed while its request was in flight.
    if (source.value !== content) return;
    if (source.value !== snapshot.content) source.value = snapshot.content;
    savedContent = snapshot.content;
    version = snapshot.version;
    uncertain = false;
    source.disabled = false;
    report(snapshot);
  } catch (error) {
    if (source.value === content) status.textContent = error.message;
  } finally {
    busy = false;
    controls();
    scheduleSave();
  }
}

source.addEventListener('input', function () {
  if (!uncertain) status.textContent = `Unsaved changes · autosaving after typing stops · based on v${version}`;
  controls();
  scheduleSave();
});
reload.addEventListener('click', function () { load(); });
save.addEventListener('click', saveSource);
async function saveSource() {
  clearTimeout(saveTimer);
  if (!canSave()) return;
  const content = source.value;
  busy = true;
  status.textContent = 'Saving through the cell…';
  controls();
  try {
    const response = await fetch('/api/source', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version, content }),
    });
    const snapshot = await response.json();
    if (!response.ok) throw new Error(snapshot.error);
    version = snapshot.version;
    savedContent = content;
    report(snapshot);
    if (source.value !== content) status.textContent += ' Newer local edits are still unsaved.';
  } catch (error) {
    uncertain = true;
    status.textContent = error.message + ' Automatic syncing is paused. Your text has been kept. Copy it before reloading.';
  } finally {
    busy = false;
    controls();
    scheduleSave();
  }
}
window.addEventListener('beforeunload', function (event) {
  if (hasChanges()) {
    event.preventDefault();
    event.returnValue = '';
  }
});
async function waitForPreview() {
  try {
    const response = await fetch('/api/preview');
    const preview = await response.json();
    if (preview.state === 'ready') {
      document.querySelector('iframe').src = 'http://127.0.0.1:3031';
      document.querySelector('#preview-status').textContent = 'Slidev renders the materialized source. Rendering errors appear here, separately from save status.';
      return;
    }
    document.querySelector('#preview-status').textContent = preview.state === 'error'
      ? 'Preview unavailable. Correct the source and save again, or inspect the terminal.'
      : 'Starting the preview…';
  } catch {
    document.querySelector('#preview-status').textContent = 'Runner unavailable. Check the terminal.';
  }
  setTimeout(waitForPreview, 1000);
}
load();
setInterval(function () { load(true); }, 2000);
waitForPreview();
