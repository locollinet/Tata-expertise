import type { Router } from 'express';
import type multer from 'multer';
import type { GoogleGenAI } from '@google/genai';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { db } from './db.ts';
import { extractReadableDocumentText } from './docxExtract.ts';
import { PHOTO_GROUP_PRESETS } from '../shared/types.ts';
import type { DeadlineType, DeadlineStatus, KnowledgeCategory, InboxPhotoRef } from '../shared/types.ts';

export interface AiFieldRouteDeps {
  upload: multer.Multer;
  uploadsDir: string;
  createGeminiClient: (apiKey: string) => GoogleGenAI;
  getCandidateGeminiModels: () => string[];
  applyGeminiThinkingConfig: (config: Record<string, any>, model: string) => void;
  formatRoccoGeminiError: (err: unknown) => {
    status: number;
    message: string;
    retryable: boolean;
    raw: string;
  };
  pickPrimaryGeminiError: (errors: unknown[]) => unknown;
  getGeminiStatusCode: (err: unknown) => number | undefined;
  parseJsonSafe: <T>(val: any, fallback: T) => T;
}

const VALID_DEADLINE_TYPES: DeadlineType[] = [
  'deplacement',
  'reunion',
  'dire',
  'rapport',
  'relance_pieces',
  'facturation',
  'autre',
];

const VALID_DEADLINE_STATUSES: DeadlineStatus[] = ['a_venir', 'fait', 'annule'];
const VALID_KNOWLEDGE_CATEGORIES: KnowledgeCategory[] = ['pense_bete', 'clause', 'modele_rapport'];

function hasGeminiAuthConfigured(): { hasAuth: boolean; apiKey: string } {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || process.env.API_KEY || '';
  const hasAuth = Boolean(apiKey) || String(process.env.AI_BACKEND || '').toLowerCase() === 'vertex';
  return { hasAuth, apiKey };
}

function guessImageMime(filename: string): string {
  const low = filename.toLowerCase();
  if (low.endsWith('.png')) return 'image/png';
  if (low.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function sanitizeBasename(rawName: unknown): string {
  if (typeof rawName !== 'string') return '';
  const cleaned = path.basename(rawName.split('?')[0].split('#')[0].trim());
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) return '';
  return cleaned;
}

function normalizeDeadlineType(raw: unknown): DeadlineType {
  const val = String(raw || '').trim().toLowerCase() as DeadlineType;
  return VALID_DEADLINE_TYPES.includes(val) ? val : 'autre';
}

function normalizeDeadlineStatus(raw: unknown): DeadlineStatus {
  const val = String(raw || '').trim().toLowerCase() as DeadlineStatus;
  return VALID_DEADLINE_STATUSES.includes(val) ? val : 'a_venir';
}

function normalizeKnowledgeCategory(raw: unknown): KnowledgeCategory {
  const val = String(raw || '').trim().toLowerCase() as KnowledgeCategory;
  return VALID_KNOWLEDGE_CATEGORIES.includes(val) ? val : 'pense_bete';
}

function parseJsonResponseLoose(rawText: string): any {
  const cleaned = String(rawText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('Réponse JSON Gemini invalide');
  }
}

/**
 * Keeps `missions.next_deadline` and `missions.next_action` aligned with the nearest upcoming `mission_deadlines` row.
 */
export function syncMissionNextDeadline(missionId: string): void {
  if (!missionId) return;
  const nextRow = db
    .prepare(
      `SELECT due_date, label FROM mission_deadlines
       WHERE mission_id = ? AND status = 'a_venir' AND due_date != ''
       ORDER BY due_date ASC, created_at ASC LIMIT 1`
    )
    .get(missionId) as { due_date: string; label: string } | undefined;

  if (nextRow) {
    db.prepare(
      `UPDATE missions SET next_deadline = ?, next_action = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(nextRow.due_date, nextRow.label, missionId);
  } else {
    // Only clear if there were deadlines in mission_deadlines that got completed/deleted
    const anyDeadlines = db
      .prepare('SELECT COUNT(*) as c FROM mission_deadlines WHERE mission_id = ?')
      .get(missionId) as { c: number };
    if (anyDeadlines.c > 0) {
      db.prepare(
        `UPDATE missions SET next_deadline = NULL, updated_at = datetime('now') WHERE id = ?`
      ).run(missionId);
    }
  }
}

const FRENCH_MONTHS: Record<string, number> = {
  janvier: 1, janv: 1,
  fevrier: 2, fév: 2, fev: 2, février: 2,
  mars: 3,
  avril: 4, avr: 4,
  mai: 5,
  juin: 6,
  juillet: 7, juil: 7,
  aout: 8, août: 8,
  septembre: 9, sept: 9,
  octobre: 10, oct: 10,
  novembre: 11, nov: 11,
  decembre: 12, déc: 12, dec: 12, décembre: 12,
};

function inferDeadlineTypeFromText(excerpt: string): DeadlineType {
  const low = excerpt.toLowerCase();
  if (/\b(d[ée]placement|visite|site|atelier|train|valenciennes|lyon|toulouse|paris|nancy|bordeaux|sur\s+place|constatations?)\b/i.test(low)) {
    return 'deplacement';
  }
  if (/\b(r[ée]union|visio|convocation|contradictoire|expertise)\b/i.test(low)) {
    return 'reunion';
  }
  if (/\b(dire|observations?|avocat|r[ée]ponse\s+confr[èe]re)\b/i.test(low)) {
    return 'dire';
  }
  if (/\b(rapport|note\s+technique|note\s+de\s+situation|remise|envoi)\b/i.test(low)) {
    return 'rapport';
  }
  if (/\b(factur|honoraires|relance\s+r[èe]glement|note\s+d[' ]honoraires)\b/i.test(low)) {
    return 'facturation';
  }
  if (/\b(pi[èe]ces?|devis|atess|carnet|justificatif|attendre|r[ée]clamer)\b/i.test(low)) {
    return 'relance_pieces';
  }
  return 'autre';
}

/**
 * Deterministic fallback when offline / no Gemini key is configured: extracts explicit DD/MM(/YYYY),
 * YYYY-MM-DD, and French month dates from free text without guessing wildly.
 */
export function extractDeadlinesDeterministically(
  rawText: string,
  todayIso: string
): Array<{ due_date: string; label: string; type: DeadlineType; source_excerpt: string }> {
  const text = String(rawText || '').trim();
  if (!text) return [];
  const currentYear = Number(todayIso.slice(0, 4)) || new Date().getFullYear();
  const currentMonth = Number(todayIso.slice(5, 7)) || 1;
  const results: Array<{ due_date: string; label: string; type: DeadlineType; source_excerpt: string }> = [];
  const seen = new Set<string>();

  const segments = text.split(/[\n.;]+/).map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    // 1. YYYY-MM-DD
    const isoMatch = seg.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
    if (isoMatch) {
      const due = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
      const key = `${due}|${seg}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({
          due_date: due,
          label: seg.slice(0, 120),
          type: inferDeadlineTypeFromText(seg),
          source_excerpt: seg.slice(0, 160),
        });
      }
      continue;
    }

    // 2. DD/MM/YYYY or DD/MM
    const frNumMatch = seg.match(/\b(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](20\d{2}|\d{2}))?\b/);
    if (frNumMatch) {
      const day = Number(frNumMatch[1]);
      const month = Number(frNumMatch[2]);
      if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
        let year = currentYear;
        if (frNumMatch[3]) {
          year = frNumMatch[3].length === 2 ? 2000 + Number(frNumMatch[3]) : Number(frNumMatch[3]);
        } else if (month < currentMonth - 1) {
          year = currentYear + 1;
        }
        const due = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const key = `${due}|${seg}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({
            due_date: due,
            label: seg.slice(0, 120),
            type: inferDeadlineTypeFromText(seg),
            source_excerpt: seg.slice(0, 160),
          });
        }
        continue;
      }
    }

    // 3. "12 mars" or "12 mars 2027"
    const frWordMatch = seg.match(
      /\b(\d{1,2})\s+(janvier|janv|f[ée]vrier|f[ée]v|mars|avril|avr|mai|juin|juillet|juil|ao[ûu]t|septembre|sept|octobre|oct|novembre|nov|d[ée]cembre|d[ée]c)(?:\s+(20\d{2}))?\b/i
    );
    if (frWordMatch) {
      const day = Number(frWordMatch[1]);
      const monthKey = frWordMatch[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const month = FRENCH_MONTHS[monthKey] || FRENCH_MONTHS[frWordMatch[2].toLowerCase()];
      if (day >= 1 && day <= 31 && month) {
        let year = frWordMatch[3] ? Number(frWordMatch[3]) : currentYear;
        if (!frWordMatch[3] && month < currentMonth - 1) year = currentYear + 1;
        const due = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const key = `${due}|${seg}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({
            due_date: due,
            label: seg.slice(0, 120),
            type: inferDeadlineTypeFromText(seg),
            source_excerpt: seg.slice(0, 160),
          });
        }
      }
    }
  }

  return results;
}

async function runGeminiWithFallback(
  deps: AiFieldRouteDeps,
  apiKey: string,
  parts: any[],
  options: { responseMimeType?: string; timeoutMs?: number; systemInstruction?: string } = {}
): Promise<{ text: string; model: string }> {
  const ai = deps.createGeminiClient(apiKey);
  const candidateModels = deps.getCandidateGeminiModels();
  const baseTimeout = options.timeoutMs ?? 45_000;
  const attemptErrors: unknown[] = [];

  for (let idx = 0; idx < candidateModels.length; idx++) {
    const model = candidateModels[idx];
    const isLast = idx === candidateModels.length - 1;
    const modelTimeoutMs = isLast ? baseTimeout : Math.min(baseTimeout, 30_000);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout Gemini ${model} (> ${modelTimeoutMs}ms)`)), modelTimeoutMs);
      });
      const config: Record<string, any> = {};
      if (options.responseMimeType) config.responseMimeType = options.responseMimeType;
      if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
      deps.applyGeminiThinkingConfig(config, model);

      const response: any = await Promise.race([
        ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts }],
          config,
        }),
        timeoutPromise,
      ]);
      const replyText = String(response?.text || '').trim();
      if (replyText) {
        return { text: replyText, model };
      }
      attemptErrors.push(new Error(`Réponse vide du modèle ${model}`));
    } catch (err: any) {
      attemptErrors.push(err);
      const code = deps.getGeminiStatusCode(err);
      if (code === 401 || code === 403) break;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  throw deps.pickPrimaryGeminiError(attemptErrors);
}

export function registerAiFieldRoutes(apiRouter: Router, deps: AiFieldRouteDeps): void {
  const { upload, uploadsDir, formatRoccoGeminiError, parseJsonSafe } = deps;

  // =========================================================================
  // 1. NOTES DE VISITE TERRAIN & BOÎTE DE RÉCEPTION CAPTURE EXPRESS
  // =========================================================================
  apiRouter.get('/field-notes', (req, res) => {
    const missionId = typeof req.query.mission_id === 'string' ? req.query.mission_id.trim() : '';
    const inboxOnly = req.query.inbox === '1' || req.query.inbox === 'true';

    let rows: any[] = [];
    if (inboxOnly) {
      rows = db
        .prepare('SELECT * FROM field_notes WHERE mission_id IS NULL OR mission_id = "" ORDER BY visit_date DESC, created_at DESC')
        .all() as any[];
    } else if (missionId) {
      rows = db
        .prepare('SELECT * FROM field_notes WHERE mission_id = ? ORDER BY visit_date DESC, created_at DESC')
        .all(missionId) as any[];
    } else {
      rows = db
        .prepare('SELECT * FROM field_notes ORDER BY visit_date DESC, created_at DESC')
        .all() as any[];
    }

    const photosByNote = new Map<string, any[]>();
    if (rows.length > 0) {
      const allLinkedPhotos = missionId
        ? (db.prepare("SELECT * FROM photos WHERE mission_id = ? AND field_note_id != '' ORDER BY order_index ASC").all(missionId) as any[])
        : (db.prepare("SELECT * FROM photos WHERE field_note_id != '' ORDER BY order_index ASC").all() as any[]);
      for (const ph of allLinkedPhotos) {
        const nid = String(ph.field_note_id || '');
        if (!nid) continue;
        const arr = photosByNote.get(nid);
        if (arr) arr.push(ph);
        else photosByNote.set(nid, [ph]);
      }
    }

    const formatted = rows.map((r) => ({
      ...r,
      mission_id: r.mission_id || null,
      tags: parseJsonSafe<string[]>(r.tags, []),
      inbox_photos: parseJsonSafe<InboxPhotoRef[]>(r.inbox_photos_json, []),
      photos: photosByNote.get(r.id) || [],
    }));
    res.json(formatted);
  });

  apiRouter.post('/field-notes', (req, res) => {
    const body = req.body || {};
    const rawMissionId = typeof body.mission_id === 'string' && body.mission_id.trim() ? body.mission_id.trim() : null;
    let missionCode = '';
    if (rawMissionId) {
      const m = db.prepare('SELECT id, code FROM missions WHERE id = ?').get(rawMissionId) as any;
      if (!m) return res.status(404).json({ error: 'Dossier introuvable' });
      missionCode = m.code;
    }

    const id = `fn-${uuidv4().slice(0, 8)}`;
    const visitDate = String(body.visit_date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const title = String(body.title || `Visite du ${visitDate.split('-').reverse().join('/')}`).trim();
    const location = String(body.location || '').trim();
    const rawText = String(body.raw_text || '').trim();
    const cleanedText = String(body.cleaned_text || '').trim();
    const tags = Array.isArray(body.tags) ? body.tags.map((t: any) => String(t).trim()).filter(Boolean) : [];
    const inboxPhotos = Array.isArray(body.inbox_photos) ? body.inbox_photos : [];

    db.prepare(`
      INSERT INTO field_notes (id, mission_id, mission_code, title, visit_date, location, raw_text, cleaned_text, tags, inbox_photos_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      rawMissionId,
      missionCode,
      title,
      visitDate,
      location,
      rawText,
      cleanedText,
      JSON.stringify(tags),
      JSON.stringify(inboxPhotos)
    );

    res.json({
      id,
      mission_id: rawMissionId,
      mission_code: missionCode,
      title,
      visit_date: visitDate,
      location,
      raw_text: rawText,
      cleaned_text: cleanedText,
      tags,
      inbox_photos: inboxPhotos,
      photos: [],
      message: rawMissionId ? 'Note de visite enregistrée' : 'Note enregistrée dans la boîte de réception terrain',
    });
  });

  apiRouter.put('/field-notes/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM field_notes WHERE id = ?').get(req.params.id) as any;
    if (!existing) return res.status(404).json({ error: 'Note terrain introuvable' });

    const body = req.body || {};
    let nextMissionId: string | null = existing.mission_id || null;
    let nextMissionCode: string = existing.mission_code || '';

    if (body.mission_id !== undefined) {
      const requestedId = typeof body.mission_id === 'string' && body.mission_id.trim() ? body.mission_id.trim() : null;
      if (requestedId) {
        const m = db.prepare('SELECT id, code FROM missions WHERE id = ?').get(requestedId) as any;
        if (!m) return res.status(404).json({ error: 'Dossier cible introuvable' });
        nextMissionId = m.id;
        nextMissionCode = m.code;
      } else {
        nextMissionId = null;
        nextMissionCode = '';
      }
    }

    const nextTitle = body.title !== undefined ? String(body.title).trim() : existing.title;
    const nextDate = body.visit_date !== undefined ? String(body.visit_date).slice(0, 10) : existing.visit_date;
    const nextLocation = body.location !== undefined ? String(body.location).trim() : (existing.location || '');
    const nextRawText = body.raw_text !== undefined ? String(body.raw_text) : existing.raw_text;
    const nextCleanedText = body.cleaned_text !== undefined ? String(body.cleaned_text) : (existing.cleaned_text || '');
    const nextTags = body.tags !== undefined
      ? (Array.isArray(body.tags) ? body.tags.map((t: any) => String(t).trim()).filter(Boolean) : [])
      : parseJsonSafe<string[]>(existing.tags, []);

    const inboxPhotos = parseJsonSafe<InboxPhotoRef[]>(existing.inbox_photos_json, []);
    let promotedCount = 0;
    let remainingInboxJson = existing.inbox_photos_json || '[]';

    const tx = db.transaction(() => {
      // Promote inbox_photos into real `photos` rows when assigning an inbox note to a mission
      if (!existing.mission_id && nextMissionId && inboxPhotos.length > 0) {
        const countRow = db.prepare('SELECT COUNT(*) as c FROM photos WHERE mission_id = ?').get(nextMissionId) as { c: number };
        let nextIdx = Number(countRow?.c || 0);
        const insPhoto = db.prepare(`
          INSERT INTO photos (id, mission_id, filename, original_name, caption, taken_at, order_index, sub_section, photo_group, field_note_id, is_selected_for_report)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'terrain', ?, ?, 1)
        `);
        for (const iph of inboxPhotos) {
          insPhoto.run(
            iph.id || `photo-${uuidv4().slice(0, 8)}`,
            nextMissionId,
            iph.filename,
            iph.original_name || iph.filename,
            iph.caption || '',
            iph.taken_at || nextDate,
            nextIdx++,
            iph.photo_group || '',
            existing.id
          );
          promotedCount++;
        }
        remainingInboxJson = '[]';
      }

      db.prepare(`
        UPDATE field_notes SET
          mission_id = ?, mission_code = ?, title = ?, visit_date = ?, location = ?,
          raw_text = ?, cleaned_text = ?, tags = ?, inbox_photos_json = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        nextMissionId,
        nextMissionCode,
        nextTitle,
        nextDate,
        nextLocation,
        nextRawText,
        nextCleanedText,
        JSON.stringify(nextTags),
        remainingInboxJson,
        existing.id
      );
    });

    tx();

    res.json({
      id: existing.id,
      mission_id: nextMissionId,
      mission_code: nextMissionCode,
      promoted_photos: promotedCount,
      message: promotedCount > 0
        ? `Note rattachée au dossier ${nextMissionCode} avec ${promotedCount} photo(s)`
        : 'Note de visite mise à jour',
    });
  });

  apiRouter.delete('/field-notes/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM field_notes WHERE id = ?').get(req.params.id) as any;
    if (!existing) return res.status(404).json({ error: 'Note introuvable' });

    const inboxPhotos = parseJsonSafe<InboxPhotoRef[]>(existing.inbox_photos_json, []);
    const tx = db.transaction(() => {
      db.prepare("UPDATE photos SET field_note_id = '' WHERE field_note_id = ?").run(req.params.id);
      db.prepare('DELETE FROM field_notes WHERE id = ?').run(req.params.id);
    });
    tx();

    // Clean orphaned inbox files on disk if not promoted
    for (const iph of inboxPhotos) {
      const safeName = sanitizeBasename(iph.filename);
      if (safeName) {
        const fPath = path.resolve(uploadsDir, safeName);
        if (fs.existsSync(fPath)) {
          try { fs.unlinkSync(fPath); } catch {}
        }
      }
    }

    res.json({ message: 'Note terrain supprimée' });
  });

  // Voice transcription dedicated to field observations (ferroviaire / mécanique)
  apiRouter.post('/field-notes/transcribe', upload.single('audio'), async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Aucun enregistrement audio fourni.' });

    try {
      const { hasAuth, apiKey } = hasGeminiAuthConfigured();
      if (!hasAuth) {
        return res.status(503).json({
          error: "Clé API Gemini non configurée sur le serveur pour la transcription vocale.",
          retryable: false,
        });
      }

      const buf = fs.readFileSync(file.path);
      if (buf.length > 15 * 1024 * 1024) {
        return res.status(413).json({ error: 'Enregistrement audio trop volumineux (max 15 Mo).', retryable: false });
      }

      let mime = (file.mimetype || 'audio/webm').split(';')[0].trim().toLowerCase();
      const lowName = file.originalname.toLowerCase();
      if (lowName.endsWith('.mp3')) mime = 'audio/mp3';
      else if (lowName.endsWith('.wav')) mime = 'audio/wav';
      else if (lowName.endsWith('.m4a')) mime = 'audio/m4a';
      else if (lowName.endsWith('.ogg')) mime = 'audio/ogg';
      else if (!mime.startsWith('audio/')) mime = 'audio/webm';

      const missionHint = String(req.body?.mission_code || '').trim();
      const prompt = `Transcris fidèlement cette dictée vocale de terrain de Valentine Pécheux (experte ferroviaire et mécanique VP EXPERTISE)${missionHint ? ` sur le dossier ${missionHint}` : ''}.
Consignes :
- Restitue exactement le vocabulaire technique ferroviaire et mécanique (bogie, essieu, boîte d'essieu, table de roulement, boudin, longeron, traverse de tête, tampon, attelage, timonerie, UIC, ATESS, Teloc, réfaction...).
- Corrige la ponctuation et structure en phrases ou puces propres, SANS rien inventer ni ajouter de cause ou responsabilité.
- Renvoie UNIQUEMENT le texte transcrit en français professionnel.`;

      const result = await runGeminiWithFallback(
        deps,
        apiKey,
        [
          { text: prompt },
          { inlineData: { mimeType: mime, data: buf.toString('base64') } },
        ],
        { timeoutMs: 45_000 }
      );

      res.json({ transcript: result.text, model: result.model });
    } catch (err: any) {
      const formatted = formatRoccoGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, retryable: formatted.retryable });
    } finally {
      if (file?.path && fs.existsSync(file.path)) {
        try { fs.unlinkSync(file.path); } catch {}
      }
    }
  });

  // =========================================================================
  // 2. UPLOAD MULTI-PHOTOS + LÉGENDAGE & TRI IA (VISION)
  // =========================================================================
  apiRouter.post('/photos/batch', upload.array('photos', 20), (req, res) => {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      return res.status(400).json({ error: 'Aucune photo reçue.' });
    }

    const missionId = typeof req.body?.mission_id === 'string' && req.body.mission_id.trim() ? req.body.mission_id.trim() : '';
    const fieldNoteId = typeof req.body?.field_note_id === 'string' && req.body.field_note_id.trim() ? req.body.field_note_id.trim() : '';
    const photoGroup = String(req.body?.photo_group || '').trim();
    const subSection = String(req.body?.sub_section || 'terrain').trim() || 'terrain';
    const defaultCaption = String(req.body?.caption || '').trim();

    if (!missionId) {
      if (!fieldNoteId) {
        for (const f of files) {
          try { fs.unlinkSync(f.path); } catch {}
        }
        return res.status(400).json({ error: 'mission_id ou field_note_id requis.' });
      }
      const note = db.prepare('SELECT * FROM field_notes WHERE id = ?').get(fieldNoteId) as any;
      if (!note) {
        return res.status(404).json({ error: 'Note terrain introuvable.' });
      }
      const existingInbox = parseJsonSafe<InboxPhotoRef[]>(note.inbox_photos_json, []);
      const added: InboxPhotoRef[] = files.map((f) => ({
        id: `photo-${uuidv4().slice(0, 8)}`,
        filename: f.filename,
        original_name: f.originalname,
        caption: defaultCaption,
        photo_group: photoGroup,
        taken_at: note.visit_date || new Date().toISOString().slice(0, 10),
      }));
      const merged = [...existingInbox, ...added];
      db.prepare("UPDATE field_notes SET inbox_photos_json = ?, updated_at = datetime('now') WHERE id = ?")
        .run(JSON.stringify(merged), fieldNoteId);
      return res.json({ photos: added, inbox: true, count: added.length });
    }

    const mission = db.prepare('SELECT id, code FROM missions WHERE id = ?').get(missionId) as any;
    if (!mission) return res.status(404).json({ error: 'Dossier introuvable.' });

    const countRow = db.prepare('SELECT COUNT(*) as c FROM photos WHERE mission_id = ?').get(missionId) as { c: number };
    let nextIdx = Number(countRow?.c || 0);
    const insPhoto = db.prepare(`
      INSERT INTO photos (id, mission_id, filename, original_name, caption, order_index, sub_section, photo_group, field_note_id, is_selected_for_report)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);

    const created: any[] = [];
    const tx = db.transaction(() => {
      for (const f of files) {
        const id = `photo-${uuidv4().slice(0, 8)}`;
        insPhoto.run(
          id,
          missionId,
          f.filename,
          f.originalname,
          defaultCaption,
          nextIdx,
          subSection,
          photoGroup,
          fieldNoteId
        );
        created.push({
          id,
          mission_id: missionId,
          filename: f.filename,
          original_name: f.originalname,
          caption: defaultCaption,
          order_index: nextIdx,
          sub_section: subSection,
          photo_group: photoGroup,
          field_note_id: fieldNoteId || null,
          is_selected_for_report: true,
        });
        nextIdx++;
      }
    });
    tx();

    res.json({ photos: created, inbox: false, count: created.length });
  });

  apiRouter.post('/missions/:id/photos/ai-caption', async (req, res) => {
    const mission = db.prepare('SELECT id, code, title, insured_party FROM missions WHERE id = ?').get(req.params.id) as any;
    if (!mission) return res.status(404).json({ error: 'Dossier non trouvé' });

    const { hasAuth, apiKey } = hasGeminiAuthConfigured();
    if (!hasAuth) {
      return res.status(503).json({
        error: "Clé API Gemini non configurée sur le serveur pour l'analyse Vision des photos.",
        retryable: false,
      });
    }

    const requestedIds: string[] = Array.isArray(req.body?.photo_ids) ? req.body.photo_ids : [];
    const contextNotes = String(req.body?.context_notes || '').trim();

    const allPhotos = db
      .prepare('SELECT * FROM photos WHERE mission_id = ? ORDER BY order_index ASC, created_at ASC')
      .all(mission.id) as any[];

    const targetPhotos = (requestedIds.length > 0
      ? allPhotos.filter((p) => requestedIds.includes(p.id))
      : allPhotos.filter((p) => p.is_selected_for_report)
    ).slice(0, 12);

    if (targetPhotos.length === 0) {
      return res.status(400).json({ error: 'Aucune photo sélectionnée à analyser.' });
    }

    const parts: any[] = [];
    const includedPhotos: any[] = [];
    let totalBytes = 0;
    const MAX_VISION_BYTES = 12 * 1024 * 1024;

    for (const ph of targetPhotos) {
      const safeName = sanitizeBasename(ph.filename);
      if (!safeName) continue;
      const diskPath = path.resolve(uploadsDir, safeName);
      if (!fs.existsSync(diskPath)) continue;
      const buf = fs.readFileSync(diskPath);
      if (totalBytes + buf.length > MAX_VISION_BYTES) break;
      totalBytes += buf.length;
      includedPhotos.push(ph);
    }

    if (includedPhotos.length === 0) {
      return res.status(400).json({
        error: "Les fichiers image ne sont pas présents dans le cache serveur. Rechargez ou resynchronisez les photos depuis le Cloud.",
        retryable: true,
      });
    }

    const prompt = `Tu assistes Valentine Pécheux (experte ferroviaire et mécanique, VP EXPERTISE) pour trier par rubrique/organe et légender des photos terrain du dossier ${mission.code} (${mission.title}${mission.insured_party ? ` — ${mission.insured_party}` : ''}).

Rubriques officielles autorisées (choisis la plus exacte dans cette liste) :
${PHOTO_GROUP_PRESETS.map((g) => `- ${g}`).join('\n')}

${contextNotes ? `Notes de visite terrain de Valentine :\n"""\n${contextNotes.slice(0, 4000)}\n"""\n` : ''}
Photos fournies (${includedPhotos.length}) :
${includedPhotos.map((p, idx) => `${idx + 1}. photo_id="${p.id}" | fichier="${p.original_name}" | légende actuelle="${p.caption || ''}"`).join('\n')}

RÈGLES STRICTES :
1. Observe attentivement chaque image dans l'ordre fourni.
2. Propose pour chaque image :
   - "photo_group" : une des rubriques autorisées ci-dessus (ex. "Vue générale", "Plaque constructeur", "Châssis", "Essieux / Bogie", "Freinage / Attelage", "Détail avarie", "Environnement / Voie", "Autre").
   - "caption" : légende technique courte, sobre et factuelle en français (8 à 18 mots max, ex. "Vue de détail du longeron gauche présentant une déformation localisée" ou "Plaque constructeur et cartouche UIC du wagon").
   - "order_index" : ordre logique de présentation dans un rapport (0, 1, 2... en mettant les vues générales et plaques d'identification d'abord, puis par organe).
3. NE JAMAIS INVENTER de numéro de série illisible ni de cause/responsabilité du sinistre.

Renvoie UNIQUEMENT un JSON valide :
{
  "suggestions": [
    { "photo_id": "...", "photo_group": "...", "caption": "...", "order_index": 0 }
  ]
}`;

    parts.push({ text: prompt });
    for (const ph of includedPhotos) {
      const safeName = sanitizeBasename(ph.filename);
      const buf = fs.readFileSync(path.resolve(uploadsDir, safeName));
      parts.push({ text: `Image pour photo_id="${ph.id}" (${ph.original_name}) :` });
      parts.push({
        inlineData: {
          mimeType: guessImageMime(safeName),
          data: buf.toString('base64'),
        },
      });
    }

    try {
      const result = await runGeminiWithFallback(deps, apiKey, parts, {
        responseMimeType: 'application/json',
        timeoutMs: 60_000,
      });
      const parsed = parseJsonResponseLoose(result.text);
      const validIds = new Set(includedPhotos.map((p) => p.id));
      const suggestions = (Array.isArray(parsed?.suggestions) ? parsed.suggestions : [])
        .filter((s: any) => s && validIds.has(s.photo_id))
        .map((s: any, idx: number) => ({
          photo_id: String(s.photo_id),
          photo_group: PHOTO_GROUP_PRESETS.includes(s.photo_group) ? s.photo_group : 'Autre',
          caption: String(s.caption || '').trim().slice(0, 240),
          order_index: Number.isFinite(Number(s.order_index)) ? Number(s.order_index) : idx,
        }));

      res.json({ suggestions, model: result.model, analyzed_count: includedPhotos.length });
    } catch (err: any) {
      const formatted = formatRoccoGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, retryable: formatted.retryable });
    }
  });

  // =========================================================================
  // 3. STUDIO IA DE CO-RÉDACTION DE RAPPORT (NOTES + PHOTOS + PIÈCES + BIBLIOTHÈQUE)
  // =========================================================================
  apiRouter.post('/missions/:id/report/ai-draft', async (req, res) => {
    const rawMission = db.prepare('SELECT * FROM missions WHERE id = ?').get(req.params.id) as any;
    if (!rawMission) return res.status(404).json({ error: 'Dossier non trouvé' });

    const { hasAuth, apiKey } = hasGeminiAuthConfigured();
    if (!hasAuth) {
      return res.status(503).json({
        error: "Clé API Gemini non configurée sur le serveur pour la co-rédaction IA.",
        retryable: false,
      });
    }

    const body = req.body || {};
    const deliverableType = String(body.deliverable_type || 'constatations');
    const fieldNoteIds: string[] = Array.isArray(body.field_note_ids) ? body.field_note_ids : [];
    const photoIds: string[] = Array.isArray(body.photo_ids) ? body.photo_ids : [];
    const documentIds: string[] = Array.isArray(body.document_ids) ? body.document_ids : [];
    const extraInstructions = String(body.extra_instructions || '').trim();
    const refineSection = typeof body.refine_section === 'string' ? body.refine_section.trim() : '';
    const currentDraft = body.current_draft && typeof body.current_draft === 'object' ? body.current_draft : null;

    const attendees = db.prepare('SELECT * FROM attendees WHERE mission_id = ?').all(rawMission.id) as any[];
    const damageLines = db.prepare('SELECT * FROM damage_lines WHERE mission_id = ? ORDER BY order_index ASC').all(rawMission.id) as any[];
    const existingDraft = db.prepare('SELECT * FROM report_drafts WHERE mission_id = ?').get(rawMission.id) as any;

    const allNotes = db.prepare('SELECT * FROM field_notes WHERE mission_id = ? ORDER BY visit_date ASC, created_at ASC').all(rawMission.id) as any[];
    const selectedNotes = fieldNoteIds.length > 0 ? allNotes.filter((n) => fieldNoteIds.includes(n.id)) : allNotes;

    const allPhotos = db.prepare('SELECT * FROM photos WHERE mission_id = ? ORDER BY order_index ASC, created_at ASC').all(rawMission.id) as any[];
    const selectedPhotosRaw = photoIds.length > 0
      ? allPhotos.filter((p) => photoIds.includes(p.id))
      : allPhotos.filter((p) => p.is_selected_for_report);

    // Order photos exactly the way generateDeliverableDocx groups them so [Photo N] matches Word output!
    const hasGroups = selectedPhotosRaw.some((p) => String(p.photo_group || '').trim().length > 0);
    let orderedPhotosForReport = [...selectedPhotosRaw];
    if (hasGroups) {
      const groupBuckets = new Map<string, any[]>();
      for (const ph of selectedPhotosRaw) {
        const g = String(ph.photo_group || '').trim() || 'Autres photographies terrain';
        const arr = groupBuckets.get(g);
        if (arr) arr.push(ph);
        else groupBuckets.set(g, [ph]);
      }
      orderedPhotosForReport = Array.from(groupBuckets.values()).flat();
    }

    const allDocs = db.prepare('SELECT * FROM documents WHERE mission_id = ? ORDER BY COALESCE(piece_number, 9999) ASC, created_at ASC').all(rawMission.id) as any[];
    const selectedDocs = documentIds.length > 0 ? allDocs.filter((d) => documentIds.includes(d.id)) : allDocs.slice(0, 8);

    const extractedDocBlocks: string[] = [];
    const pdfDocParts: any[] = [];
    let totalPdfBytes = 0;
    const MAX_DRAFT_PDF_BYTES = 12 * 1024 * 1024;
    let attachedPdfCount = 0;

    for (const d of selectedDocs.slice(0, 6)) {
      const safeName = sanitizeBasename(d.filename);
      const diskPath = safeName ? path.resolve(uploadsDir, safeName) : '';
      let preview = '';
      let attachedAsPdf = false;
      if (diskPath && fs.existsSync(diskPath)) {
        try {
          const buf = fs.readFileSync(diskPath);
          const isRealPdf = buf.length >= 4 && buf.subarray(0, 4).toString() === '%PDF';
          if (isRealPdf) {
            if (attachedPdfCount < 3 && totalPdfBytes + buf.length <= MAX_DRAFT_PDF_BYTES) {
              totalPdfBytes += buf.length;
              attachedPdfCount++;
              attachedAsPdf = true;
              pdfDocParts.push({
                text: `[Pièce PDF n°${d.piece_number || '?'}] ${d.original_name} (${d.category || 'autre'})${d.caption ? ` — ${d.caption}` : ''} :`,
              });
              pdfDocParts.push({
                inlineData: {
                  mimeType: 'application/pdf',
                  data: buf.toString('base64'),
                },
              });
            }
          } else {
            const ext = await extractReadableDocumentText(buf, d.original_name, d.mime_type);
            if (ext.kind !== 'binary' && ext.text) {
              preview = ext.text.slice(0, 4500);
            }
          }
        } catch {}
      }
      extractedDocBlocks.push(
        `- [Pièce n°${d.piece_number || '?'}] ${d.original_name} (${d.category || 'autre'})${d.caption ? ` — ${d.caption}` : ''}` +
          (attachedAsPdf
            ? ' [PDF joint intégralement ci-dessous — lis-le attentivement]'
            : preview
            ? `\n  Extrait :\n  ${preview.replace(/\n/g, '\n  ')}`
            : '')
      );
    }

    const knowledgeRows = db.prepare('SELECT * FROM knowledge_items WHERE is_active = 1 ORDER BY category ASC, title ASC').all() as any[];
    const knowledgeBlock = knowledgeRows
      .map((k) => `### [${k.category}] ${k.title}\n${String(k.content || '').slice(0, 2500)}`)
      .join('\n\n')
      .slice(0, 14_000);

    const legacyRawNotes = String(existingDraft?.raw_field_notes || '').trim();
    const notesBlock = [
      ...selectedNotes.map(
        (n) =>
          `- [${n.visit_date}${n.location ? ` — ${n.location}` : ''}] ${n.title}\n  ${String(n.cleaned_text || n.raw_text || '').trim()}`
      ),
      ...(legacyRawNotes ? [`- [Notes brutes historiques du brouillon]\n  ${legacyRawNotes}`] : []),
    ].join('\n\n');

    const photoManifestLines = orderedPhotosForReport.map(
      (p, idx) =>
        `Photo ${idx + 1} | Rubrique="${p.photo_group || 'Terrain'}" | Légende="${p.caption || p.original_name}"`
    );

    const prompt = `Tu es l'assistant rédactionnel expert de **Valentine Pécheux** (Cabinet **VP EXPERTISE** — Ingénierie Mécanique & Matériels Ferroviaires).
Tu prépares un livrable de type : **${deliverableType}** pour le dossier **${rawMission.code} — ${rawMission.title}**.

=== DONNÉES DU DOSSIER ===
- Mandant : ${rawMission.insurance_client || 'N/A'} (V/Réf. ${rawMission.case_reference || 'N/A'})
- Assuré : ${rawMission.insured_party || 'N/A'}
- Garantie : ${rawMission.guarantee_type || 'RC'} | Judiciaire : ${rawMission.is_judicial ? 'Oui' : 'Non'}
- Date sinistre : ${rawMission.incident_date || 'N/A'} | Réception : ${rawMission.reception_date || 'N/A'}
- Description initiale : ${rawMission.description || 'N/A'}
- Pense-bête dossier : ${rawMission.memo_notes || 'Aucun'}
- Participants (${attendees.length}) : ${attendees.map((a) => `${a.name} (${a.organization} — ${a.role})`).join(', ') || 'Non saisis'}
- Lignes de préjudice (${damageLines.length}) : ${damageLines.map((d) => `${d.label} (Réclamé ${d.claimed_amount} € HT / Retenu ${d.retained_amount} € HT)`).join(' ; ') || 'Aucune'}

=== NOTES DE VISITE TERRAIN SÉLECTIONNÉES ===
${notesBlock || 'Aucune note terrain saisie.'}

=== PLANCHE PHOTO SÉLECTIONNÉE (ORDRE EXACT DU WORD) ===
${photoManifestLines.join('\n') || 'Aucune photo sélectionnée.'}

=== PIÈCES & DOCUMENTS DU DOSSIER ===
${extractedDocBlocks.join('\n') || 'Aucune pièce jointe sélectionnée.'}

=== MÉMOIRE MÉTIER VP EXPERTISE (PENSES-BÊTES, CLAUSES & STYLE) ===
${knowledgeBlock || 'Utiliser le style sobre et factuel VP Expertise.'}

${currentDraft ? `=== BROUILLON ACTUEL À AMÉLIORER ===\n- section_facts: ${String(currentDraft.section_facts || '').slice(0, 3000)}\n- section_observations: ${String(currentDraft.section_observations || '').slice(0, 5000)}\n- section_analysis: ${String(currentDraft.section_analysis || '').slice(0, 3000)}\n- section_conclusions: ${String(currentDraft.section_conclusions || '').slice(0, 2000)}\n` : ''}
${refineSection ? `=== ACTION DEMANDÉE : RETRAVAILLER SPÉCIFIQUEMENT LA SECTION "${refineSection}" (conserve les autres sections cohérentes) ===\n` : ''}
${extraInstructions ? `=== CONSIGNE SPÉCIFIQUE DE VALENTINE ===\n${extraInstructions}\n` : ''}

RÈGLES DÉONTOLOGIQUES ET RÉDACTIONNELLES IMPÉRATIVES :
1. Respecte strictement le style de Valentine Pécheux : sobre, précis, professionnel, technique ferroviaire/mécanique.
2. **Séparation stricte** :
   - \`section_facts\` : faits objectifs, dates, mission, matériels identifiés.
   - \`section_observations\` : constatations matérielles directes organisées par organe/thème, avec **renvois explicites [Photo 1], [Photo 2], ...** correspondant exactement aux numéros ci-dessus, et mentions des dires attribuées explicitement (« Selon les déclarations de l’assuré… »).
   - \`section_analysis\` : analyse technique prudente distinguant faits établis, hypothèses techniques à vérifier et points dépendant de pièces/démontage. **NE JAMAIS INVENTER une cause ou une responsabilité.**
   - \`section_conclusions\` : position claire à ce stade, suites opérationnelles et réserves adaptées.
3. \`missing_points\` : liste courte et actionnable des points de la check-list VP Expertise ou pièces manquantes dans les notes/documents ci-dessus.
4. \`suggested_clauses\` : 1 à 3 clauses/réserves pertinentes issues de la Bibliothèque VP Expertise adaptées à ce dossier.

Renvoie UNIQUEMENT un JSON valide :
{
  "section_facts": "...",
  "section_observations": "...",
  "section_analysis": "...",
  "section_conclusions": "...",
  "missing_points": ["..."],
  "suggested_clauses": [{ "title": "...", "content": "..." }]
}`;

    const parts: any[] = [{ text: prompt }, ...pdfDocParts];
    // Attach up to 8 selected photos in Vision within a 12 MiB memory budget
    let totalImgBytes = 0;
    const MAX_DRAFT_IMG_BYTES = 12 * 1024 * 1024;
    let attachedVisionCount = 0;
    for (let i = 0; i < orderedPhotosForReport.length && attachedVisionCount < 8; i++) {
      const ph = orderedPhotosForReport[i];
      const safeName = sanitizeBasename(ph.filename);
      if (!safeName) continue;
      const diskPath = path.resolve(uploadsDir, safeName);
      if (!fs.existsSync(diskPath)) continue;
      const buf = fs.readFileSync(diskPath);
      if (totalImgBytes + buf.length > MAX_DRAFT_IMG_BYTES) break;
      totalImgBytes += buf.length;
      attachedVisionCount++;
      parts.push({ text: `[Photo ${i + 1}] (${ph.photo_group || 'Terrain'}) : ${ph.caption || ph.original_name}` });
      parts.push({
        inlineData: {
          mimeType: guessImageMime(safeName),
          data: buf.toString('base64'),
        },
      });
    }

    try {
      const result = await runGeminiWithFallback(deps, apiKey, parts, {
        responseMimeType: 'application/json',
        timeoutMs: 75_000,
      });
      const parsed = parseJsonResponseLoose(result.text);

      res.json({
        section_facts: String(parsed?.section_facts || '').trim(),
        section_observations: String(parsed?.section_observations || '').trim(),
        section_analysis: String(parsed?.section_analysis || '').trim(),
        section_conclusions: String(parsed?.section_conclusions || '').trim(),
        missing_points: Array.isArray(parsed?.missing_points)
          ? parsed.missing_points.map((x: any) => String(x || '').trim()).filter(Boolean)
          : [],
        suggested_clauses: Array.isArray(parsed?.suggested_clauses)
          ? parsed.suggested_clauses
              .filter((c: any) => c && (c.title || c.content))
              .map((c: any) => ({
                title: String(c.title || 'Clause VP').trim(),
                content: String(c.content || '').trim(),
              }))
          : [],
        ordered_photo_ids: orderedPhotosForReport.map((p) => p.id),
        model: result.model,
      });
    } catch (err: any) {
      const formatted = formatRoccoGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, retryable: formatted.retryable });
    }
  });

  // =========================================================================
  // 4. PENSE-BÊTE INTELLIGENT & ÉCHÉANCIER PAR DOSSIER / MULTI-DOSSIERS
  // =========================================================================
  apiRouter.put('/missions/:id/memo', (req, res) => {
    const mission = db.prepare('SELECT id FROM missions WHERE id = ?').get(req.params.id) as any;
    if (!mission) return res.status(404).json({ error: 'Dossier non trouvé' });

    const memoNotes = String(req.body?.memo_notes ?? '');
    db.prepare("UPDATE missions SET memo_notes = ?, updated_at = datetime('now') WHERE id = ?").run(memoNotes, mission.id);
    res.json({ memo_notes: memoNotes, message: 'Pense-bête enregistré' });
  });

  apiRouter.post('/missions/:id/extract-deadlines', async (req, res) => {
    const mission = db.prepare('SELECT id, code, title FROM missions WHERE id = ?').get(req.params.id) as any;
    if (!mission) return res.status(404).json({ error: 'Dossier non trouvé' });

    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Texte requis pour analyser les dates et échéances.' });

    const todayIso = new Date().toISOString().slice(0, 10);
    const { hasAuth, apiKey } = hasGeminiAuthConfigured();

    if (!hasAuth) {
      const proposals = extractDeadlinesDeterministically(text, todayIso);
      return res.json({ proposals, model: 'local_deterministic' });
    }

    const prompt = `Tu analyses une note pense-bête de Valentine Pécheux (experte VP EXPERTISE) sur le dossier ${mission.code} (${mission.title}).
Date du jour : ${todayIso}.

Texte libre à analyser :
"""
${text.slice(0, 6000)}
"""

Objectif : extrais TOUTES les dates, déplacements, réunions, remises de rapport, délais de dires ou rappels de facturation mentionnés (dates explicites comme "14/01", "12 mars", ou relatives comme "vendredi prochain", "fin janvier", "dans 15 jours").
- Convertis chaque date en format exact YYYY-MM-DD (en te basant sur ${todayIso} ; si l'année n'est pas précisée et que le mois est déjà passé cette année, prends l'année suivante).
- Choisis le type le plus exact parmi : "deplacement" | "reunion" | "dire" | "rapport" | "relance_pieces" | "facturation" | "autre".
- Ne crée rien s'il n'y a aucune date ou échéance temporelle identifiable (renvoie alors "proposals": []).

Renvoie UNIQUEMENT un JSON valide :
{
  "proposals": [
    {
      "due_date": "YYYY-MM-DD",
      "label": "Libellé court et clair (ex: Déplacement Valenciennes — constatations)",
      "type": "deplacement",
      "source_excerpt": "Passage exact du texte d'origine"
    }
  ]
}`;

    try {
      const result = await runGeminiWithFallback(deps, apiKey, [{ text: prompt }], {
        responseMimeType: 'application/json',
        timeoutMs: 25_000,
      });
      const parsed = parseJsonResponseLoose(result.text);
      const rawProposals = Array.isArray(parsed?.proposals) ? parsed.proposals : [];
      const proposals = rawProposals
        .filter((p: any) => p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.due_date || '').trim()))
        .map((p: any) => ({
          due_date: String(p.due_date).trim(),
          label: String(p.label || 'Échéance dossier').trim().slice(0, 160),
          type: normalizeDeadlineType(p.type),
          source_excerpt: String(p.source_excerpt || '').trim().slice(0, 180),
        }));

      res.json({ proposals, model: result.model });
    } catch (err: any) {
      const formatted = formatRoccoGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, retryable: formatted.retryable });
    }
  });

  apiRouter.get('/deadlines', (req, res) => {
    const missionId = typeof req.query.mission_id === 'string' ? req.query.mission_id.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';

    let sql = `
      SELECT d.*, m.title as mission_title, m.insurance_client
      FROM mission_deadlines d
      JOIN missions m ON d.mission_id = m.id
      WHERE 1=1
    `;
    const params: any[] = [];
    if (missionId) {
      sql += ' AND d.mission_id = ?';
      params.push(missionId);
    }
    if (status) {
      sql += ' AND d.status = ?';
      params.push(status);
    }
    sql += ' ORDER BY d.due_date ASC, d.created_at ASC';

    res.json(db.prepare(sql).all(...params));
  });

  apiRouter.post('/deadlines', (req, res) => {
    const body = req.body || {};
    const items = Array.isArray(body.items) ? body.items : [body];
    if (items.length === 0) {
      return res.status(400).json({ error: 'Aucune échéance fournie.' });
    }

    const insStmt = db.prepare(`
      INSERT INTO mission_deadlines (id, mission_id, mission_code, due_date, label, type, status, source, source_excerpt, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const created: any[] = [];
    const touchedMissions = new Set<string>();

    const tx = db.transaction(() => {
      for (const item of items) {
        const mId = String(item?.mission_id || body.mission_id || '').trim();
        const dueDate = String(item?.due_date || '').trim().slice(0, 10);
        const label = String(item?.label || '').trim();
        if (!mId || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || !label) continue;

        const mission = db.prepare('SELECT id, code FROM missions WHERE id = ?').get(mId) as any;
        if (!mission) continue;

        const id = `dl-${uuidv4().slice(0, 8)}`;
        const type = normalizeDeadlineType(item?.type);
        const status = normalizeDeadlineStatus(item?.status);
        const source = String(item?.source || body.source || 'manual').trim() || 'manual';
        const excerpt = String(item?.source_excerpt || '').trim();
        const notes = String(item?.notes || '').trim();

        insStmt.run(id, mission.id, mission.code, dueDate, label, type, status, source, excerpt, notes);
        touchedMissions.add(mission.id);
        created.push({
          id,
          mission_id: mission.id,
          mission_code: mission.code,
          due_date: dueDate,
          label,
          type,
          status,
          source,
          source_excerpt: excerpt,
          notes,
        });
      }
      for (const mId of touchedMissions) {
        syncMissionNextDeadline(mId);
      }
    });

    tx();

    if (created.length === 0) {
      return res.status(400).json({ error: 'Échéance invalide (dossier, date YYYY-MM-DD et libellé requis).' });
    }

    res.json({ created, count: created.length });
  });

  apiRouter.put('/deadlines/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM mission_deadlines WHERE id = ?').get(req.params.id) as any;
    if (!existing) return res.status(404).json({ error: 'Échéance introuvable' });

    const body = req.body || {};
    const dueDate = body.due_date !== undefined ? String(body.due_date).slice(0, 10) : existing.due_date;
    const label = body.label !== undefined ? String(body.label).trim() : existing.label;
    const type = body.type !== undefined ? normalizeDeadlineType(body.type) : existing.type;
    const status = body.status !== undefined ? normalizeDeadlineStatus(body.status) : existing.status;
    const notes = body.notes !== undefined ? String(body.notes) : (existing.notes || '');

    db.prepare(`
      UPDATE mission_deadlines SET
        due_date = ?, label = ?, type = ?, status = ?, notes = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(dueDate, label, type, status, notes, existing.id);

    syncMissionNextDeadline(existing.mission_id);
    res.json({ id: existing.id, due_date: dueDate, label, type, status, notes });
  });

  apiRouter.delete('/deadlines/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM mission_deadlines WHERE id = ?').get(req.params.id) as any;
    if (!existing) return res.status(404).json({ error: 'Échéance introuvable' });

    db.prepare('DELETE FROM mission_deadlines WHERE id = ?').run(existing.id);
    syncMissionNextDeadline(existing.mission_id);
    res.json({ message: 'Échéance supprimée' });
  });

  // =========================================================================
  // 5. BIBLIOTHÈQUE MÉTIER VP EXPERTISE (PENSES-BÊTES, CLAUSES, MODÈLES)
  // =========================================================================
  apiRouter.get('/knowledge', (req, res) => {
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const rows = (category
      ? db.prepare('SELECT * FROM knowledge_items WHERE category = ? ORDER BY is_active DESC, title ASC').all(category)
      : db.prepare('SELECT * FROM knowledge_items ORDER BY category ASC, is_active DESC, title ASC').all()) as any[];

    res.json(
      rows.map((r) => ({
        ...r,
        tags: parseJsonSafe<string[]>(r.tags, []),
        is_active: Boolean(r.is_active),
      }))
    );
  });

  apiRouter.post('/knowledge', (req, res) => {
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const content = String(body.content || '').trim();
    if (!title || !content) {
      return res.status(400).json({ error: 'Titre et contenu requis.' });
    }

    const id = `kn-${uuidv4().slice(0, 8)}`;
    const category = normalizeKnowledgeCategory(body.category);
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t: any) => String(t).trim()).filter(Boolean)
      : String(body.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
    const sourceFilename = String(body.source_filename || '').trim();
    const isActive = body.is_active === false ? 0 : 1;

    db.prepare(`
      INSERT INTO knowledge_items (id, category, title, tags, content, source_filename, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, category, title, JSON.stringify(tags), content, sourceFilename, isActive);

    res.json({
      id,
      category,
      title,
      tags,
      content,
      source_filename: sourceFilename,
      is_active: Boolean(isActive),
    });
  });

  apiRouter.put('/knowledge/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM knowledge_items WHERE id = ?').get(req.params.id) as any;
    if (!existing) return res.status(404).json({ error: 'Fiche bibliothèque introuvable' });

    const body = req.body || {};
    const category = body.category !== undefined ? normalizeKnowledgeCategory(body.category) : existing.category;
    const title = body.title !== undefined ? String(body.title).trim() : existing.title;
    const content = body.content !== undefined ? String(body.content) : existing.content;
    const tags = body.tags !== undefined
      ? (Array.isArray(body.tags) ? body.tags.map((t: any) => String(t).trim()).filter(Boolean) : String(body.tags).split(',').map((t) => t.trim()).filter(Boolean))
      : parseJsonSafe<string[]>(existing.tags, []);
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;

    db.prepare(`
      UPDATE knowledge_items SET
        category = ?, title = ?, tags = ?, content = ?, is_active = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(category, title, JSON.stringify(tags), content, isActive, existing.id);

    res.json({ id: existing.id, category, title, tags, content, is_active: Boolean(isActive) });
  });

  apiRouter.delete('/knowledge/:id', (req, res) => {
    db.prepare('DELETE FROM knowledge_items WHERE id = ?').run(req.params.id);
    res.json({ message: 'Fiche bibliothèque supprimée' });
  });

  apiRouter.post('/knowledge/import-file', upload.single('file'), async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Aucun fichier fourni.' });

    try {
      const buf = fs.readFileSync(file.path);
      const isRealPdf = buf.length >= 4 && buf.subarray(0, 4).toString() === '%PDF';
      let extractedText = '';

      if (isRealPdf) {
        const { hasAuth, apiKey } = hasGeminiAuthConfigured();
        if (!hasAuth) {
          return res.status(503).json({
            error: "Clé API Gemini non configurée pour extraire le texte d'un PDF (utilisez un .docx ou .txt).",
            retryable: false,
          });
        }
        if (buf.length > 10 * 1024 * 1024) {
          return res.status(413).json({ error: 'PDF trop volumineux (> 10 Mo) pour import dans la bibliothèque.', retryable: false });
        }
        const resGem = await runGeminiWithFallback(
          deps,
          apiKey,
          [
            {
              text: "Extrais fidèlement la structure, les rubriques et le texte clé de ce document pour servir de modèle ou pense-bête métier dans VP Expertise (sans commenter, renvoie directement le texte structuré exploitable).",
            },
            { inlineData: { mimeType: 'application/pdf', data: buf.toString('base64') } },
          ],
          { timeoutMs: 45_000 }
        );
        extractedText = resGem.text;
      } else {
        const parsed = await extractReadableDocumentText(buf, file.originalname, file.mimetype);
        if (parsed.kind === 'binary' || !parsed.text) {
          return res.status(400).json({
            error: "Format binaire non lisible. Importez un fichier .docx, .pdf ou .txt.",
          });
        }
        extractedText = parsed.text;
      }

      const defaultTitle = file.originalname.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      res.json({
        title: defaultTitle || 'Document importé',
        content: extractedText.slice(0, 25_000),
        source_filename: file.originalname,
      });
    } catch (err: any) {
      const formatted = formatRoccoGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, retryable: formatted.retryable });
    } finally {
      if (file?.path && fs.existsSync(file.path)) {
        try { fs.unlinkSync(file.path); } catch {}
      }
    }
  });
}
