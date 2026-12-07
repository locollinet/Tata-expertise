import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Plus,
  Upload,
  Save,
  Trash2,
  Check,
  Loader2,
  AlertCircle,
  ListChecks,
  ShieldCheck,
  FileText,
} from 'lucide-react';
import type { KnowledgeCategory, KnowledgeItem } from '@shared/types.js';
import { api } from '../api.js';

interface KnowledgeLibraryViewProps {
  onDataChanged?: () => void;
}

const CATEGORY_TABS: Array<{
  key: KnowledgeCategory;
  label: string;
  desc: string;
  icon: typeof ListChecks;
}> = [
  {
    key: 'pense_bete',
    label: 'Penses-bêtes & Checklists',
    desc: 'Points techniques à vérifier sur le terrain et pièces à réclamer selon le sinistre.',
    icon: ListChecks,
  },
  {
    key: 'clause',
    label: 'Clauses & Réserves types',
    desc: 'Paragraphes juridiques et réserves techniques réutilisables en 1 clic dans vos rapports.',
    icon: ShieldCheck,
  },
  {
    key: 'modele_rapport',
    label: 'Modèles & Style de rapports',
    desc: 'Extraits de vos vrais rapports VP Expertise et consignes de style pour Rocco & le Studio IA.',
    icon: FileText,
  },
];

export const KnowledgeLibraryView: React.FC<KnowledgeLibraryViewProps> = ({ onDataChanged }) => {
  const [items, setItems] = useState<KnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeCat, setActiveCat] = useState<KnowledgeCategory>('pense_bete');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Create / Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [tagsStr, setTagsStr] = useState('');
  const [content, setContent] = useState('');
  const [sourceFilename, setSourceFilename] = useState('');
  const [saving, setSaving] = useState(false);
  const [importingFile, setImportingFile] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const loadItems = async () => {
    setLoading(true);
    try {
      const list = await api.getKnowledgeItems();
      setItems(list);
      setErrorMsg(null);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossible de charger la bibliothèque VP Expertise.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadItems();
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setTagsStr('');
    setContent('');
    setSourceFilename('');
    setShowForm(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const tags = tagsStr.split(',').map((t) => t.trim()).filter(Boolean);
      if (editingId) {
        await api.updateKnowledgeItem(editingId, {
          category: activeCat,
          title: title.trim(),
          tags,
          content: content.trim(),
        });
      } else {
        await api.createKnowledgeItem({
          category: activeCat,
          title: title.trim(),
          tags,
          content: content.trim(),
          source_filename: sourceFilename || undefined,
          is_active: true,
        });
      }
      resetForm();
      await loadItems();
      onDataChanged?.();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la sauvegarde.');
    } finally {
      setSaving(false);
    }
  };

  const handleImportFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setImportingFile(true);
    setErrorMsg(null);
    try {
      const res = await api.importKnowledgeFile(file);
      setEditingId(null);
      setTitle(res.title);
      setContent(res.content);
      setSourceFilename(res.source_filename);
      setShowForm(true);
    } catch (err: any) {
      setErrorMsg(err?.message || "Impossible d'importer ce document.");
    } finally {
      setImportingFile(false);
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const handleToggleActive = async (item: KnowledgeItem) => {
    try {
      await api.updateKnowledgeItem(item.id, { is_active: !item.is_active });
      await loadItems();
      onDataChanged?.();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la mise à jour.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteKnowledgeItem(id);
      if (editingId === id) resetForm();
      await loadItems();
      onDataChanged?.();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la suppression.');
    }
  };

  const filtered = items.filter((it) => it.category === activeCat);
  const activeTabMeta = CATEGORY_TABS.find((t) => t.key === activeCat) || CATEGORY_TABS[0];

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center space-x-2">
            <BookOpen className="w-5 h-5 text-[#0f3854]" />
            <h1 className="text-lg font-extrabold text-slate-900">
              Mémoire Métier VP Expertise
            </h1>
          </div>
          <p className="text-xs text-slate-600">
            Tout ce qui est actif ici est injecté directement dans <strong>Rocco</strong> et dans le <strong>Studio de rédaction IA</strong> : vos check-lists, vos réserves et vos vrais rapports modèles.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="inline-flex items-center space-x-1.5 px-3 py-2 bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-200 rounded-xl text-xs font-bold cursor-pointer">
            {importingFile ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            <span>{importingFile ? 'Extraction…' : 'Importer un Word / PDF'}</span>
            <input
              ref={importInputRef}
              type="file"
              accept=".docx,.pdf,.txt,.md"
              disabled={importingFile}
              onChange={(e) => handleImportFile(e.target.files)}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setShowForm(true);
            }}
            className="inline-flex items-center space-x-1.5 px-3.5 py-2 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-xl text-xs font-bold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Nouvelle fiche</span>
          </button>
        </div>
      </div>

      {/* Sous-onglets catégories */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {CATEGORY_TABS.map((tab) => {
          const Icon = tab.icon;
          const count = items.filter((i) => i.category === tab.key).length;
          const isActive = activeCat === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setActiveCat(tab.key);
                setShowForm(false);
                setEditingId(null);
              }}
              className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
                isActive
                  ? 'bg-[#0f3854] text-white border-[#0f3854] shadow-sm'
                  : 'bg-white text-slate-800 border-slate-200 hover:border-sky-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center space-x-2">
                  <Icon className={`w-4 h-4 ${isActive ? 'text-sky-200' : 'text-[#0f3854]'}`} />
                  <span className="text-xs font-bold">{tab.label}</span>
                </div>
                <span className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-full ${isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'}`}>
                  {count}
                </span>
              </div>
              <p className={`text-[11px] mt-1.5 leading-snug ${isActive ? 'text-sky-100' : 'text-slate-500'}`}>
                {tab.desc}
              </p>
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {showForm && (
        <form onSubmit={handleSave} className="bg-white rounded-2xl border border-sky-200 p-5 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">
              {editingId ? 'Modifier la fiche' : `Ajouter dans « ${activeTabMeta.label} »`}
            </h2>
            {sourceFilename && (
              <span className="text-[11px] font-mono bg-sky-50 text-[#0f3854] px-2 py-0.5 rounded border border-sky-200">
                Importé de : {sourceFilename}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Titre clair (ex. : Rapport type déraillement wagon fret)"
              required
              className="text-xs border border-slate-200 rounded-xl px-3 py-2 bg-slate-50 focus:bg-white"
            />
            <input
              type="text"
              value={tagsStr}
              onChange={(e) => setTagsStr(e.target.value)}
              placeholder="Mots-clés séparés par virgule (essieu, bogie, RC...)"
              className="text-xs border border-slate-200 rounded-xl px-3 py-2 bg-slate-50 focus:bg-white"
            />
          </div>
          <textarea
            rows={7}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Contenu détaillé de la check-list, de la clause ou extrait de rapport modèle..."
            required
            className="w-full text-xs border border-slate-200 rounded-xl p-3 bg-slate-50 focus:bg-white leading-relaxed"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center space-x-1.5 px-4 py-1.5 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Enregistrement…' : 'Enregistrer'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Liste des fiches */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500">
          Chargement de la bibliothèque métier…
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500">
          Aucune fiche dans cette catégorie pour le moment.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((item) => (
            <div
              key={item.id}
              className={`bg-white rounded-2xl border p-4 shadow-2xs space-y-2.5 transition-opacity ${
                item.is_active ? 'border-slate-200' : 'border-slate-200/60 opacity-60'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900">{item.title}</h3>
                    {item.source_filename && (
                      <span className="text-[10px] font-mono text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                        {item.source_filename}
                      </span>
                    )}
                  </div>
                  {item.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {item.tags.map((tg, i) => (
                        <span key={i} className="text-[10px] font-semibold bg-sky-50 text-[#0f3854] border border-sky-200 px-1.5 py-0.5 rounded">
                          {tg}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleActive(item)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                      item.is_active
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-slate-100 text-slate-500 border-slate-200'
                    }`}
                    title="Activer/désactiver dans le contexte de Rocco et du Studio IA"
                  >
                    {item.is_active && <Check className="w-3 h-3" />}
                    <span>{item.is_active ? 'Actif IA' : 'Inactif'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(item.id);
                      setTitle(item.title);
                      setTagsStr(item.tags.join(', '));
                      setContent(item.content);
                      setSourceFilename(item.source_filename || '');
                      setShowForm(true);
                    }}
                    className="px-2.5 py-1 text-[11px] font-semibold text-[#0f3854] hover:bg-sky-50 rounded-lg cursor-pointer"
                  >
                    Modifier
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(item.id)}
                    className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                    title="Supprimer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed bg-slate-50/70 rounded-xl p-3 border border-slate-100">
                {item.content}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
