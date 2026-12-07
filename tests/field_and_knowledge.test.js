import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import JSZip from 'jszip';
import { initDatabase, db } from '../server/db.ts';
import { apiRouter } from '../server/api.ts';
import { extractTextFromDocxBuffer, extractReadableDocumentText } from '../server/docxExtract.ts';
import { buildRoccoCompactSnapshot } from '../server/roccoSnapshot.ts';
import { generateDeliverableDocx } from '../server/docx.ts';
import { extractDeadlinesDeterministically } from '../server/aiFieldRoutes.ts';

initDatabase();

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);
  return app;
}

async function withServer(fn) {
  const app = createTestServer();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('extractTextFromDocxBuffer et extractReadableDocumentText : lit les .docx proprement et rejette les binaires', async () => {
  const zip = new JSZip();
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>Rapport d&apos;expertise ferroviaire &amp; mécanique</w:t></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Essieu 1</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Déformation boudin</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`
  );
  const docxBuf = await zip.generateAsync({ type: 'nodebuffer' });

  const extracted = await extractTextFromDocxBuffer(docxBuf);
  assert.ok(extracted.includes("Rapport d'expertise ferroviaire & mécanique"));
  assert.ok(extracted.includes('Essieu 1 | Déformation boudin'));

  const resDocx = await extractReadableDocumentText(docxBuf, 'note_expertise.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(resDocx.kind, 'docx');
  assert.ok(resDocx.text.includes('Essieu 1 | Déformation boudin'));

  // Real template_rapport.docx also parses cleanly
  const tplBuf = fs.readFileSync(path.resolve(process.cwd(), 'server/assets/template_rapport.docx'));
  const tplText = await extractTextFromDocxBuffer(tplBuf);
  assert.equal(typeof tplText, 'string');

  // Legacy binary .doc or raw NUL-byte buffer must be marked binary (never sent as UTF-8 garbage)
  const binaryBuf = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x00, 0x01, 0x02]);
  const resBin = await extractReadableDocumentText(binaryBuf, 'ancien.doc', 'application/msword');
  assert.equal(resBin.kind, 'binary');
  assert.equal(resBin.text, '');
});

test('field_notes inbox + promotion photos vers dossier lors du rattachement', async () => {
  const uploadsDir = process.env.UPLOADS_DIR || path.resolve(process.cwd(), 'data/uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQzwAEjFAMAAYNAgH9l5hZAAAAAElFTkSuQmCC';

  const testMissionId = `m-fn-${Date.now()}`;
  const testMissionCode = `VPFN${String(Date.now()).slice(-4)}`;
  db.prepare(`
    INSERT INTO missions (id, code, title, case_reference, status, insurance_client, reception_date, description, current_step, next_action)
    VALUES (?, ?, 'Mission Test Terrain', 'REF-FN', 'en_cours', 'AXA', '2026-12-01', 'Test', 'En cours', '')
  `).run(testMissionId, testMissionCode);

  let createdNoteId = '';
  const createdPhotoFilenames = [];

  try {
    await withServer(async (baseUrl) => {
      // 1. Create inbox note without mission_id
      const r1 = await fetch(`${baseUrl}/field-notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Visite triage Nord',
          visit_date: '2026-12-07',
          location: 'Valenciennes',
          raw_text: 'Longeron gauche déformé, essieu 2 à contrôler',
        }),
      });
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      createdNoteId = j1.id;
      assert.equal(j1.mission_id, null);

      // 2. Upload batch photo into inbox note
      const fd = new FormData();
      fd.append('field_note_id', createdNoteId);
      fd.append('photo_group', 'Châssis');
      fd.append('photos', new Blob([Buffer.from(tinyPngBase64, 'base64')], { type: 'image/png' }), 'chassis_test.png');

      const r2 = await fetch(`${baseUrl}/photos/batch`, { method: 'POST', body: fd });
      assert.equal(r2.status, 200);
      const j2 = await r2.json();
      assert.equal(j2.inbox, true);
      assert.equal(j2.count, 1);
      createdPhotoFilenames.push(j2.photos[0].filename);

      // 3. Assign inbox note to real mission -> promotes inbox photo into `photos`
      const r3 = await fetch(`${baseUrl}/field-notes/${createdNoteId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: testMissionId }),
      });
      assert.equal(r3.status, 200);
      const j3 = await r3.json();
      assert.equal(j3.mission_id, testMissionId);
      assert.equal(j3.promoted_photos, 1);

      const promotedPhotos = db.prepare('SELECT * FROM photos WHERE mission_id = ? AND field_note_id = ?').all(testMissionId, createdNoteId);
      assert.equal(promotedPhotos.length, 1);
      assert.equal(promotedPhotos[0].photo_group, 'Châssis');
    });
  } finally {
    db.prepare('DELETE FROM photos WHERE mission_id = ?').run(testMissionId);
    if (createdNoteId) db.prepare('DELETE FROM field_notes WHERE id = ?').run(createdNoteId);
    db.prepare('DELETE FROM missions WHERE id = ?').run(testMissionId);
    for (const fn of createdPhotoFilenames) {
      const p = path.join(uploadsDir, path.basename(fn));
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }
});

test('mission_deadlines CRUD, syncMissionNextDeadline, rappel post-déplacement et extracteur déterministe', async () => {
  const proposals = extractDeadlinesDeterministically(
    'Déplacement Valenciennes le 14/01/2027 ; attendre devis atelier avant le 28 janvier 2027',
    '2026-12-07'
  );
  assert.equal(proposals.length, 2);
  assert.equal(proposals[0].due_date, '2027-01-14');
  assert.equal(proposals[0].type, 'deplacement');
  assert.equal(proposals[1].due_date, '2027-01-28');

  const testMissionId = `m-dl-${Date.now()}`;
  const testMissionCode = `VPDL${String(Date.now()).slice(-4)}`;
  const todayIso = new Date().toISOString().slice(0, 10);
  const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  const inFiveDays = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);

  db.prepare(`
    INSERT INTO missions (id, code, title, case_reference, status, insurance_client, reception_date, description, current_step, next_action)
    VALUES (?, ?, 'Mission Échéances', 'REF-DL', 'en_cours', 'AXA', ?, 'Test', 'En cours', '')
  `).run(testMissionId, testMissionCode, todayIso);

  try {
    await withServer(async (baseUrl) => {
      // Create 1 past travel deadline (should trigger post_travel_billing_reminders) and 1 future deadline
      const rCreate = await fetch(`${baseUrl}/deadlines`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            { mission_id: testMissionId, due_date: threeDaysAgo, label: 'Déplacement site Reims', type: 'deplacement' },
            { mission_id: testMissionId, due_date: inFiveDays, label: 'Remise note technique', type: 'rapport' },
          ],
        }),
      });
      assert.equal(rCreate.status, 200);
      const jCreate = await rCreate.json();
      assert.equal(jCreate.count, 2);

      const mAfter = db.prepare('SELECT next_deadline, next_action FROM missions WHERE id = ?').get(testMissionId);
      assert.equal(mAfter.next_deadline, threeDaysAgo);

      // Dashboard should expose both upcoming_deadlines and post_travel_billing_reminders
      const rDash = await fetch(`${baseUrl}/dashboard`);
      assert.equal(rDash.status, 200);
      const dash = await rDash.json();
      assert.ok(Array.isArray(dash.upcoming_deadlines));
      assert.ok(dash.upcoming_deadlines.some((d) => d.mission_id === testMissionId));
      assert.ok(Array.isArray(dash.post_travel_billing_reminders));
      assert.ok(dash.post_travel_billing_reminders.some((r) => r.mission_id === testMissionId));

      // Mark first deadline as done -> next_deadline advances to inFiveDays
      const firstId = jCreate.created[0].id;
      const rPut = await fetch(`${baseUrl}/deadlines/${firstId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'fait' }),
      });
      assert.equal(rPut.status, 200);
      const mUpdated = db.prepare('SELECT next_deadline, next_action FROM missions WHERE id = ?').get(testMissionId);
      assert.equal(mUpdated.next_deadline, inFiveDays);
      assert.equal(mUpdated.next_action, 'Remise note technique');
    });
  } finally {
    db.prepare('DELETE FROM mission_deadlines WHERE mission_id = ?').run(testMissionId);
    db.prepare('DELETE FROM missions WHERE id = ?').run(testMissionId);
  }
});

test('knowledge_items : seed par défaut, CRUD API et injection dans buildRoccoCompactSnapshot', async () => {
  const seededCount = db.prepare('SELECT COUNT(*) as c FROM knowledge_items').get().c;
  assert.ok(seededCount >= 6, 'Les fiches métier VP Expertise par défaut doivent être initialisées');

  let createdKnId = '';
  try {
    await withServer(async (baseUrl) => {
      const rPost = await fetch(`${baseUrl}/knowledge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: 'clause',
          title: 'Clause Test Essieu VP',
          tags: ['essieu', 'test'],
          content: 'Réserve expresse de contrôle métallurgique complémentaire.',
        }),
      });
      assert.equal(rPost.status, 200);
      const created = await rPost.json();
      createdKnId = created.id;

      const snapshot = buildRoccoCompactSnapshot(db, new Date().toISOString().slice(0, 10));
      assert.ok(snapshot.includes('BIBLIOTHEQUE METIER VP EXPERTISE'));
      assert.ok(snapshot.includes('Clause Test Essieu VP'));
    });
  } finally {
    if (createdKnId) db.prepare('DELETE FROM knowledge_items WHERE id = ?').run(createdKnId);
  }
});

test('generateDeliverableDocx : regroupe les photos par photo_group avec numérotation Photo 1, Photo 2', async () => {
  const uploadsDir = process.env.UPLOADS_DIR || path.resolve(process.cwd(), 'data/uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const testPhotoName = `test-grp-${Date.now()}.png`;
  const testPhotoPath = path.join(uploadsDir, testPhotoName);
  const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQzwAEjFAMAAYNAgH9l5hZAAAAAElFTkSuQmCC';
  fs.writeFileSync(testPhotoPath, Buffer.from(tinyPngBase64, 'base64'));

  try {
    const buffer = await generateDeliverableDocx({
      mission: {
        id: 'm-grp-doc',
        code: 'VP2099888',
        title: 'Test Photos Groupées',
        case_reference: 'REF-GRP',
        insurance_client: 'ASSUREUR TEST',
      },
      options: {
        deliverable_type: 'constatations',
        include_photos: true,
        observations_text: 'Observation longeron [Photo 1] et essieu [Photo 2].',
      },
      photos: [
        {
          id: 'ph-g1',
          mission_id: 'm-grp-doc',
          filename: testPhotoName,
          original_name: 'longeron.png',
          caption: 'Déformation longeron gauche',
          photo_group: 'Châssis',
          order_index: 0,
          is_selected_for_report: true,
          created_at: '2026-12-07',
        },
        {
          id: 'ph-g2',
          mission_id: 'm-grp-doc',
          filename: testPhotoName,
          original_name: 'essieu.png',
          caption: 'Usure boudin essieu 2',
          photo_group: 'Essieux / Bogie',
          order_index: 1,
          is_selected_for_report: true,
          created_at: '2026-12-07',
        },
      ],
    });

    const zip = await JSZip.loadAsync(buffer);
    const docXml = await zip.file('word/document.xml').async('string');
    assert.ok(docXml.includes('Châssis'), 'Titre de groupe Châssis attendu dans Word');
    assert.ok(docXml.includes('Essieux / Bogie'), 'Titre de groupe Essieux / Bogie attendu dans Word');
    assert.ok(docXml.includes('Photo 1 — Déformation longeron gauche'));
    assert.ok(docXml.includes('Photo 2 — Usure boudin essieu 2'));
  } finally {
    if (fs.existsSync(testPhotoPath)) fs.unlinkSync(testPhotoPath);
  }
});
