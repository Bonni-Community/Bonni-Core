import path from 'node:path';

export async function run({ assert, page, target, entry, engine, outputDirectory, readFile }) {
  const desktop = () => target.locator('.member-desktop-page');
  const desktopIcons = () => target.getByRole('list', { name: 'Desktop-Symbole', exact: true });
  const computers = () => target.getByRole('dialog', { name: 'Computer', exact: true });
  const frame = id => target.locator('[role="dialog"][aria-label="Computer"][data-window-id="' + id + '"]');
  const inner = id => frame(id).locator('.member-file-storage');
  const content = id => inner(id).locator('.member-file-storage__content');
  const folder = (id, name) => content(id).getByRole('button', { name: name + ' öffnen', exact: true });
  const file = (id, name) => content(id).getByRole('button', { name: name + ' herunterladen', exact: true });
  const task = id => target.locator('.member-desktop-taskbar [data-window-task="' + id + '"]');
  const address = id => inner(id).getByRole('navigation', { name: 'Dateipfad', exact: true });
  const calls = () => target.evaluate(() => window.fixtureCalls);
  const record = (name, detail = {}) => entry.assertions.push({ name, ...detail });

  async function activate(id) {
    if (!await frame(id).isVisible() || await task(id).getAttribute('aria-pressed') !== 'true') await task(id).click();
    await frame(id).waitFor();
  }
  async function chooseMenu(id, name, item) {
    await activate(id);
    await inner(id).getByRole('menubar', { name: 'Dateimenü', exact: true }).getByRole('menuitem', { name, exact: true }).click();
    await inner(id).getByRole('menu', { name, exact: true }).getByRole('menuitem', { name: item, exact: true }).click();
  }
  async function atComputer(id) {
    await activate(id);
    await address(id).getByRole('button', { name: 'Computer', exact: true }).click();
    await folder(id, 'Festplatte').waitFor();
    await folder(id, 'Meine Dokumente').waitFor();
  }
  async function expectDocuments(id) {
    await file(id, 'Eigener Beleg').waitFor();
    await file(id, 'Bereitgestelltes Dokument').waitFor();
    await folder(id, 'Einkäufe').waitFor();
    assert.equal(await inner(id).getByRole('button', { name: 'Personalakte öffnen', exact: true }).count(), 0);
    return await content(id).locator('[data-desktop-item]').evaluateAll(nodes => nodes.map(node => node.dataset.desktopItem).sort());
  }
  async function createShortcut(id, name) {
    await folder(id, name).click({ button: 'right' });
    await target.getByRole('menu', { name: 'Ordneraktionen', exact: true }).getByRole('menuitem', { name: 'Verknüpfung auf dem Desktop erstellen', exact: true }).click();
  }
  async function createProgramShortcut(name) {
    await target.getByRole('button', { name: 'Start', exact: true }).click();
    await target.getByRole('navigation', { name: 'Startmenü', exact: true }).getByRole('button', { name, exact: true }).click({ button: 'right' });
    await target.getByRole('menu', { name: 'Programm', exact: true }).getByRole('menuitem', { name: 'Verknüpfung auf dem Desktop erstellen', exact: true }).click();
    await desktopIcons().getByRole('button', { name: name + ' öffnen', exact: true }).waitFor();
  }
  async function removeProgramShortcut(name) {
    const shortcut = desktopIcons().getByRole('button', { name: name + ' öffnen', exact: true });
    await shortcut.click({ button: 'right' });
    await target.getByRole('menu', { name: 'Verknüpfung', exact: true }).getByRole('menuitem', { name: 'Verknüpfung löschen', exact: true }).click();
    await shortcut.waitFor({ state: 'detached' });
  }
  async function closeAllComputers() {
    for (const id of await computers().evaluateAll(nodes => nodes.map(node => node.dataset.windowId))) {
      await activate(id);
      await frame(id).getByRole('button', { name: 'Computer schließen', exact: true }).click();
    }
  }
  async function uploadByPicker(id) {
    const chooserPromise = page.waitForEvent('filechooser');
    await chooseMenu(id, 'Extras', 'Daten Update');
    const chooser = await chooserPromise;
    await chooser.setFiles({ name: 'Menüupload.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic menu upload bytes.') });
    await inner(id).getByRole('button', { name: '1 Datei hochladen', exact: true }).waitFor();
    await target.evaluate(() => { window.fixtureHoldUploads = true; });
    await inner(id).getByRole('button', { name: '1 Datei hochladen', exact: true }).click();
    await page.waitForFunction(() => window.fixturePendingUploads.length === 1);
    const busy = inner(id).getByRole('button', { name: /Wird verschlüsselt|Wird hochgeladen|Hochladen läuft/ });
    assert.equal(await busy.isDisabled(), true, 'An actual pending transport upload has a disabled in-progress action');
    await target.evaluate(() => { window.fixtureHoldUploads = false; window.fixtureReleaseUploads(); });
    await file(id, 'Menüupload').waitFor();
  }

  assert.equal(await target.locator('.member-storage-preview').count(), 0, 'No synthetic preview storage page is used');
  await target.getByRole('button', { name: 'Start', exact: true }).click();
  const start = target.getByRole('navigation', { name: 'Startmenü', exact: true });
  await start.getByRole('button', { name: 'KontorApp', exact: true }).waitFor();
  await start.getByRole('button', { name: 'WorksApp', exact: true }).waitFor();
  assert.equal(await start.getByRole('button', { name: 'Nicht freigegeben', exact: true }).count(), 0);
  assert.equal(await start.getByRole('button', { name: 'StüberlApp', exact: true }).count(), 0, 'The fixture host registry has no Stüberl app');
  await start.getByRole('button', { name: 'WorksApp', exact: true }).click({ button: 'right' });
  await target.getByRole('menu', { name: 'Programm', exact: true }).getByRole('menuitem', { name: 'Verknüpfung auf dem Desktop erstellen', exact: true }).click();
  if (await start.isVisible()) await target.getByRole('button', { name: 'Start', exact: true }).click();
  const programShortcut = desktopIcons().getByRole('button', { name: 'WorksApp öffnen', exact: true });
  await programShortcut.click();
  assert.deepEqual(await target.evaluate(() => window.fixtureOpenedApps), ['worksapp']);
  await programShortcut.click({ button: 'right' });
  await target.getByRole('menu', { name: 'Verknüpfung', exact: true }).getByRole('menuitem', { name: 'Verknüpfung löschen', exact: true }).click();
  await programShortcut.waitFor({ state: 'detached' });
  record('Neutral host registry contract: available app listing, no Stüberl dependency, program shortcut creation/open/removal');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await desktopIcons().getByRole('button', { name: 'Computer öffnen', exact: true }).waitFor();

  await desktopIcons().getByRole('button', { name: 'Computer öffnen', exact: true }).click();
  await computers().waitFor();
  const id = await computers().first().getAttribute('data-window-id');
  await folder(id, 'Festplatte').waitFor();
  await folder(id, 'Meine Dokumente').waitFor();
  assert.equal(await content(id).getByRole('button', { name: 'Festplatte öffnen', exact: true }).count(), 1, 'Computer has one drive');
  assert.equal(await content(id).getByRole('button', { name: 'Meine Dokumente öffnen', exact: true }).count(), 1, 'Computer also has one direct documents alias');
  assert.equal(await content(id).getByRole('button', { name: 'Personalakte öffnen', exact: true }).count(), 0);
  const art = folder(id, 'Meine Dokumente').locator('.member-protected-folder-icon');
  const lock = art.locator('.member-protected-folder-icon__lock');
  const artBounds = await art.boundingBox(), lockBounds = await lock.boundingBox();
  assert(artBounds && lockBounds, 'The protected folder icon and lock are rendered');
  assert(lockBounds.x + lockBounds.width / 2 > artBounds.x + artBounds.width / 2, 'The lock is on the right of the folder');
  assert(lockBounds.y + lockBounds.height / 2 > artBounds.y + artBounds.height / 2, 'The lock is in the lower part of the folder');
  assert(lockBounds.width <= artBounds.width * 0.6 && lockBounds.height <= artBounds.height * 0.7, 'The lock is a small overlay');
  const computerScreenshot = path.join(outputDirectory, 'dashboard-meine-dokumente-' + engine + '.png');
  await page.mouse.move(1330, 800);
  await desktop().screenshot({ path: computerScreenshot });
  entry.screenshots = [{ file: computerScreenshot, scope: 'Actual reusable desktop component with Computer open, one drive and direct protected documents alias; synthetic transport data' }];
  record('Computer: one drive plus direct protected Meine Dokumente alias; lock bottom right');

  await folder(id, 'Meine Dokumente').click();
  const directInventory = await expectDocuments(id);
  await atComputer(id);
  await folder(id, 'Festplatte').click();
  await folder(id, 'Meine Dokumente').waitFor();
  assert.equal(await folder(id, 'Eigene Unterlagen').count(), 0, 'PERSONAL source root is represented through Meine Dokumente');
  assert.equal(await folder(id, 'Personalakte').count(), 0, 'No separate Personalakte entry is fabricated');
  await folder(id, 'Meine Dokumente').click();
  assert.deepEqual(await expectDocuments(id), directInventory, 'Both aliases show the same PERSONAL/DOCUMENTS union');
  const unionCalls = await calls();
  assert(unionCalls.some(call => call.method === 'GET' && call.path.endsWith('/folders/personal')));
  assert(unionCalls.some(call => call.method === 'GET' && call.path.endsWith('/folders/provided')));
  assert(!unionCalls.some(call => /view%3A|view:my-documents/.test(call.path)), 'Virtual alias never becomes a fabricated backend folder ID');
  record('Direct and drive aliases open the same real-root union, without separate Personalakte');

  const probe = await content(id).evaluate(node => { window.fixtureDocumentView = node; return true; });
  assert(probe);
  await frame(id).getByRole('button', { name: 'Computer minimieren', exact: true }).click();
  assert.equal(await frame(id).isVisible(), false);
  assert.equal(await task(id).isVisible(), true);
  await task(id).click();
  await frame(id).waitFor();
  assert.equal(await content(id).evaluate(node => node === window.fixtureDocumentView), true, 'Restore retains the same live document window');
  await expectDocuments(id);
  record('Minimize/task restore preserves the real union location and DOM');

  await uploadByPicker(id);
  let state = await target.evaluate(() => window.fixtureInspect());
  assert(state.listings.personal.files.some(item => item.displayName === 'Menüupload'));
  assert(!state.listings.provided.files.some(item => item.displayName === 'Menüupload'));
  record('Extras → Daten Update uses file picker, displays pending upload and writes to PERSONAL root');

  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['Synthetic OS-drop bytes.'], 'Hineingezogen.txt', { type: 'text/plain' }));
    return data;
  });
  await content(id).dispatchEvent('dragenter', { dataTransfer: transfer });
  await content(id).dispatchEvent('dragover', { dataTransfer: transfer });
  await content(id).dispatchEvent('drop', { dataTransfer: transfer });
  await inner(id).getByRole('button', { name: '1 Datei hochladen', exact: true }).click();
  await file(id, 'Hineingezogen').waitFor();
  await transfer.dispose();
  state = await target.evaluate(() => window.fixtureInspect());
  assert(state.listings.personal.files.some(item => item.displayName === 'Hineingezogen'));
  assert.equal(state.listings.provided.files.length, 1, 'Union uploads preserve read-only provided DOCUMENTS source');
  record('OS-file DataTransfer drop on a populated folder opens real upload workflow and persists synthetic bytes');

  await file(id, 'Eigener Beleg').click({ button: 'right' });
  const downloadPromise = page.waitForEvent('download');
  await target.getByRole('menu', { name: 'Dateiaktionen', exact: true }).getByRole('menuitem', { name: 'Herunterladen', exact: true }).click();
  const download = await downloadPromise;
  assert.equal(await readFile(await download.path(), 'utf8'), 'Synthetic personal archive document.');
  state = await target.evaluate(() => window.fixtureInspect());
  assert(state.listings.personal.files.some(item => item.id === 'personal-file'), 'Downloading retains the source');
  assert((await calls()).some(call => call.method === 'GET' && call.path.endsWith('/files/personal-file/download')));
  record('File context download emits the real transport Blob as a browser download and retains the source');

  await file(id, 'Eigener Beleg').click({ button: 'right' });
  await target.getByRole('menu', { name: 'Dateiaktionen', exact: true }).getByRole('menuitem', { name: 'Einreichen bei …', exact: true }).click();
  const submission = inner(id).getByRole('form', { name: 'Dokument einreichen', exact: true });
  await submission.waitFor();
  const destination = submission.getByRole('combobox', { name: 'Einreichen bei', exact: true });
  const options = await destination.locator('option').evaluateAll(nodes => nodes.map(node => ({ value: node.value, text: node.textContent, disabled: node.disabled })));
  assert.equal(options.find(option => option.value === 'stueberl')?.disabled, true, 'An unavailable provider target cannot be selected: ' + JSON.stringify(options));
  await destination.selectOption('kontor');
  await submission.getByRole('textbox', { name: 'Aussteller', exact: true }).fill('Synthetischer Markt');
  await submission.getByLabel('Belegdatum', { exact: true }).fill('2026-12-18');
  await submission.getByRole('textbox', { name: 'Betrag', exact: true }).fill('12,34');
  await submission.getByRole('textbox', { name: 'Belegnummer', exact: true }).fill('TEST-38');
  await submission.getByRole('textbox', { name: 'Anlass / Verwendungszweck', exact: true }).fill('Synthetische Prüfung der Providergrenze');
  assert.deepEqual(await target.evaluate(() => window.fixtureSubmissionCalls), [], 'Choosing a destination and entering fields never auto-submits');
  await submission.getByRole('button', { name: 'Einreichen', exact: true }).click();
  await page.waitForFunction(() => window.fixturePendingSubmissions.length === 1);
  assert.equal(await submission.getByRole('button', { name: 'Einreichen', exact: true }).isDisabled(), true);
  assert.equal(await inner(id).getByText(/Bei KontorApp eingereicht/).count(), 0, 'Pending provider response is not a successful submission');
  await target.evaluate(() => window.fixtureResolveSubmission({ ok: false }));
  await inner(id).getByRole('alert').filter({ hasText: 'Die Einreichung wurde nicht bestätigt.' }).waitFor();
  await submission.waitFor();
  await submission.getByRole('button', { name: 'Einreichen', exact: true }).click();
  await page.waitForFunction(() => window.fixturePendingSubmissions.length === 1);
  await target.evaluate(() => window.fixtureResolveSubmission({ ok: true, statusLabel: 'Synthetische Testbestätigung' }));
  await submission.waitFor({ state: 'detached' });
  await inner(id).getByRole('status').filter({ hasText: 'Bei KontorApp eingereicht · Status: Synthetische Testbestätigung.' }).waitFor();
  const submitted = await target.evaluate(() => window.fixtureSubmissionCalls);
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[0], { fileId: 'personal-file', target: 'kontor', payload: {
    issuer: 'Synthetischer Markt', receiptDate: '2026-12-18', amount: '12,34', receiptNo: 'TEST-38', note: 'Synthetische Prüfung der Providergrenze',
  } });
  assert((await target.evaluate(() => window.fixtureInspect())).listings.personal.files.some(item => item.id === 'personal-file'));
  record('Document submission provider boundary: prefilled source, required form, unavailable target disabled, pending/failure/success only after explicit confirmation');

  if (await target.evaluate(() => window.fixtureCentralMode)) {
    await createProgramShortcut('KontorApp');
    await createProgramShortcut('WorksApp');
    const archiveTransfer = await page.evaluateHandle(() => new DataTransfer());
    await file(id, 'Eigener Beleg').dispatchEvent('dragstart', { dataTransfer: archiveTransfer });
    const raw = await archiveTransfer.evaluate(data => data.getData('application/x-bonni-archive-file'));
    const dragged = JSON.parse(raw);
    assert.equal(dragged.fileId, 'personal-file');
    assert.equal(dragged.file.id, 'personal-file');
    assert(dragged.ownerKey, 'Archive drag includes the central owner scope');
    await frame(id).getByRole('button', { name: 'Computer minimieren', exact: true }).click();
    const beforeWindows = await target.locator('[role="dialog"][aria-label="Computer"]').count();
    const beforeSubmissions = await target.evaluate(() => window.fixtureSubmissionCalls.length);
    await desktopIcons().getByRole('button', { name: 'WorksApp öffnen', exact: true }).dispatchEvent('drop', { dataTransfer: archiveTransfer });
    assert.equal(await target.locator('[role="dialog"][aria-label="Computer"]').count(), beforeWindows, 'An unsupported program cannot open a submission');
    assert.equal(await target.evaluate(() => window.fixtureSubmissionCalls.length), beforeSubmissions);
    const wrongOwnerTransfer = await page.evaluateHandle(value => {
      const data = new DataTransfer();
      const payload = JSON.parse(value); payload.ownerKey = 'another-core-or-account';
      data.setData('application/x-bonni-archive-file', JSON.stringify(payload));
      return data;
    }, raw);
    const kontorShortcut = desktopIcons().getByRole('button', { name: 'KontorApp öffnen', exact: true });
    await kontorShortcut.dispatchEvent('drop', { dataTransfer: wrongOwnerTransfer });
    assert.equal(await target.locator('[role="dialog"][aria-label="Computer"]').count(), beforeWindows, 'A different owner scope cannot initiate a submission');
    assert.equal(await target.evaluate(() => window.fixtureSubmissionCalls.length), beforeSubmissions);
    const beforeAuthorizations = (await calls()).filter(call => call.path.endsWith('/files/personal-file/download')).length;
    await kontorShortcut.dispatchEvent('dragover', { dataTransfer: archiveTransfer });
    await kontorShortcut.dispatchEvent('drop', { dataTransfer: archiveTransfer });
    const openedWindows = await computers().evaluateAll(nodes => nodes.map(node => node.dataset.windowId));
    const droppedId = openedWindows.find(value => value !== id);
    assert(droppedId, 'A supported drop opens a review window');
    const droppedForm = inner(droppedId).getByRole('form', { name: 'Dokument einreichen', exact: true });
    await droppedForm.waitFor();
    assert.equal(await droppedForm.getByRole('combobox', { name: 'Einreichen bei', exact: true }).inputValue(), 'kontor');
    await droppedForm.getByRole('heading', { name: '„Eigener Beleg“ einreichen', exact: true }).waitFor();
    assert.equal(await target.evaluate(() => window.fixtureSubmissionCalls.length), beforeSubmissions, 'Dropping onto an app opens review without auto-submission');
    assert((await calls()).filter(call => call.path.endsWith('/files/personal-file/download')).length > beforeAuthorizations, 'Dropped file access is reauthorized through the actual archive API');
    await droppedForm.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await frame(droppedId).getByRole('button', { name: 'Computer schließen', exact: true }).click();
    await removeProgramShortcut('KontorApp');
    await removeProgramShortcut('WorksApp');
    await archiveTransfer.dispose();
    await wrongOwnerTransfer.dispose();
    await activate(id);
    record('App shortcut archive drop: supported target opens preselected authorized review without auto-submit; unsupported target and wrong owner rejected');
  }

  const beforeShortcut = (await calls()).filter(call => call.method !== 'GET');
  await createShortcut(id, 'Einkäufe');
  await frame(id).getByRole('button', { name: 'Computer minimieren', exact: true }).click();
  const shortcutButton = desktopIcons().getByRole('button', { name: 'Einkäufe öffnen', exact: true });
  await shortcutButton.waitFor();
  await shortcutButton.click({ button: 'right' });
  await target.getByRole('menu', { name: 'Verknüpfung', exact: true }).getByRole('menuitem', { name: 'Umbenennen …', exact: true }).click();
  const rename = target.getByRole('dialog', { name: 'Verknüpfung umbenennen', exact: true });
  await rename.getByRole('textbox', { name: 'Name der Verknüpfung', exact: true }).fill('Meine Einkäufe');
  await rename.getByRole('button', { name: 'Speichern', exact: true }).click();
  await desktopIcons().getByRole('button', { name: 'Meine Einkäufe öffnen', exact: true }).waitFor();
  assert.equal((await target.evaluate(() => window.fixtureInspect())).folders.purchases.name, 'Einkäufe');
  assert.deepEqual((await calls()).filter(call => call.method !== 'GET'), beforeShortcut, 'Creating/renaming a shortcut does not mutate archive data');

  await target.evaluate(() => window.fixtureSetAccount('owner-b'));
  await page.waitForFunction(() => window.fixtureRenderedAccount === 'owner-b');
  assert.equal(await desktopIcons().getByRole('button', { name: 'Meine Einkäufe öffnen', exact: true }).count(), 0, 'Another owner never receives the desktop shortcut');
  await target.evaluate(() => window.fixtureSetAccount('owner-a'));
  await page.waitForFunction(() => window.fixtureRenderedAccount === 'owner-a');
  await desktopIcons().getByRole('button', { name: 'Meine Einkäufe öffnen', exact: true }).waitFor();
  await page.reload({ waitUntil: 'domcontentloaded' });
  const restoredShortcut = desktopIcons().getByRole('button', { name: 'Meine Einkäufe öffnen', exact: true });
  await restoredShortcut.waitFor();
  await restoredShortcut.click();
  await computers().waitFor();
  const shortcutWindow = await computers().first().getAttribute('data-window-id');
  await file(shortcutWindow, 'Kassenbon').waitFor();
  record('Folder shortcuts create, rename privately, isolate owners, survive reload and open the original target');

  await closeAllComputers();
  const sourceBounds = await restoredShortcut.boundingBox();
  const trashBounds = await desktopIcons().locator('[data-desktop-item="trash"]').boundingBox();
  assert(sourceBounds && trashBounds);
  await page.mouse.move(sourceBounds.x + sourceBounds.width / 2, sourceBounds.y + 24);
  await page.mouse.down();
  await page.mouse.move(trashBounds.x + trashBounds.width / 2, trashBounds.y + trashBounds.height / 2, { steps: 12 });
  await page.mouse.up();
  await restoredShortcut.waitFor({ state: 'detached' });
  state = await target.evaluate(() => window.fixtureInspect());
  assert.equal(state.folders.purchases.name, 'Einkäufe');
  assert.equal(state.listings.purchases.files[0].id, 'purchase-file');
  assert.deepEqual((await calls()).filter(call => call.method !== 'GET'), [], 'Shortcut trash after reload issues no archive mutation');
  record('Pointer-dragging a desktop shortcut onto Papierkorb removes only its reference');

  await desktopIcons().getByRole('button', { name: 'Computer öffnen', exact: true }).click();
  await computers().waitFor();
  const docsSource = await computers().first().getAttribute('data-window-id');
  await folder(docsSource, 'Meine Dokumente').waitFor();
  await createShortcut(docsSource, 'Meine Dokumente');
  await frame(docsSource).getByRole('button', { name: 'Computer minimieren', exact: true }).click();
  await desktopIcons().getByRole('button', { name: 'Meine Dokumente öffnen', exact: true }).click();
  const docsWindows = await computers().evaluateAll(nodes => nodes.map(node => node.dataset.windowId));
  const docsShortcutWindow = docsWindows.find(value => value !== docsSource);
  assert(docsShortcutWindow);
  await expectDocuments(docsShortcutWindow);
  record('Protected documents desktop shortcut restores the virtual union through initialLocation.documents');

  assert((await calls()).every(call => !/^\/api\/apps\/stueberlapp\//.test(call.path)), 'Desktop/archive operation needs no Stüberl app endpoint');
  entry.limitations = [
    'Synthetic transport checks the existing request seam and real components; it does not verify a live Core backend, installed registry, server ACLs or real account data.',
    'OS file drop uses a browser DataTransfer fixture; native desktop drag-out must be verified on a supported real OS/browser and is not claimed here.',
  ];
}
