import React, { useState, useEffect } from 'react';
import { Plus, X } from 'lucide-react';
import { Invoice } from '@shared/types.js';

interface EditInvoiceModalProps {
  invoice: Invoice | null;
  onClose: () => void;
  onSave: (payload: {
    id: string;
    client_name: string;
    client_address: string;
    subject: string;
    advance_amount: number;
    lines: Array<{
      id?: string;
      activity_id?: string | null;
      expense_id?: string | null;
      description: string;
      quantity: number;
      time_spent: number | null;
      unit_price_ht: number;
    }>;
  }) => Promise<void>;
}

export const EditInvoiceModal: React.FC<EditInvoiceModalProps> = ({
  invoice,
  onClose,
  onSave,
}) => {
  const [clientName, setClientName] = useState('');
  const [clientAddress, setClientAddress] = useState('');
  const [subject, setSubject] = useState('');
  const [advance, setAdvance] = useState('0');
  const [lines, setLines] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!invoice) return;
    setClientName(invoice.client_name || '');
    setClientAddress(invoice.client_address || '');
    setSubject(invoice.subject || '');
    setAdvance(String(invoice.advance_amount || 0));
    setLines(
      (invoice.lines || []).map(l => ({
        ...l,
        quantity: String(l.quantity),
        time_spent: l.time_spent !== null && l.time_spent !== undefined ? String(l.time_spent) : '',
        unit_price_ht: String(l.unit_price_ht),
      }))
    );
  }, [invoice]);

  if (!invoice) return null;

  const computedHT = Math.round(
    lines.reduce((acc, line) => {
      const q = parseFloat(String(line.quantity).replace(',', '.')) || 1;
      const t = line.time_spent !== '' ? parseFloat(String(line.time_spent).replace(',', '.')) : null;
      const u = parseFloat(String(line.unit_price_ht).replace(',', '.')) || 0;
      return acc + Math.round((t !== null && !isNaN(t) ? q * t : q) * u * 100) / 100;
    }, 0) * 100
  ) / 100;
  const vatRate = typeof invoice.vat_rate === 'number' ? invoice.vat_rate : 0.2;
  const computedTVA = Math.round(computedHT * vatRate * 100) / 100;
  const parsedAdv = parseFloat(advance.replace(',', '.')) || 0;
  const computedNet = Math.round((computedHT + computedTVA - parsedAdv) * 100) / 100;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const cleanedLines = lines.map(l => ({
        id: l.id,
        activity_id: l.activity_id,
        expense_id: l.expense_id,
        description: l.description,
        quantity: parseFloat(String(l.quantity).replace(',', '.')) || 1,
        time_spent: l.time_spent !== '' ? parseFloat(String(l.time_spent).replace(',', '.')) : null,
        unit_price_ht: parseFloat(String(l.unit_price_ht).replace(',', '.')) || 0,
      }));
      await onSave({
        id: invoice.id,
        client_name: clientName.trim(),
        client_address: clientAddress.trim(),
        subject: subject.trim(),
        advance_amount: parsedAdv,
        lines: cleanedLines,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs overflow-y-auto">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl p-6 border border-slate-200 space-y-4 text-xs max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div>
            <h3 className="font-bold text-slate-900 text-sm">
              Modifier la Note d&apos;honoraires N° {invoice.invoice_number} ({invoice.mission_code})
            </h3>
            <p className="text-[11px] text-slate-500">
              Corrigez librement l&apos;adresse client, l&apos;objet, les heures (Tps) ou les montants : le Word (.docx) et les totaux se mettent à jour automatiquement.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Destinataire & Adresse client */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Destinataire (Client facturé)</label>
              <input
                type="text"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="ex: HELVETIA"
                className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Adresse de facturation (1 ligne par élément)
              </label>
              <textarea
                rows={3}
                value={clientAddress}
                onChange={(e) => setClientAddress(e.target.value)}
                placeholder={"25 Quai Lamandé\n76600 LE HAVRE"}
                className="w-full rounded-lg border-slate-300 p-2 border bg-white leading-snug"
              />
              {(clientName.trim() || clientAddress.trim()) && (
                <div className="mt-1.5 p-2 rounded-lg bg-white border border-slate-200/80 text-[11px] text-slate-600 leading-tight">
                  <div className="text-[9px] uppercase font-bold text-slate-400 mb-0.5">
                    Aperçu bloc destinataire Word
                  </div>
                  {clientName.trim() && <div className="font-semibold text-slate-800">{clientName.trim()}</div>}
                  {clientAddress
                    .replace(/\r\n/g, '\n')
                    .split('\n')
                    .map((l) => l.trim())
                    .filter(Boolean)
                    .flatMap((line) => {
                      const m = line.match(/^(.+?)\s*[-–—/]?\s+(\d{5}\s+[A-Za-zÀ-ÿ0-9'’.\-()\s]+)$/);
                      if (m && m[1].replace(/[\s,;—–\-\/]+$/, '').trim().length >= 4) {
                        return [m[1].replace(/[\s,;—–\-\/]+$/, '').trim(), m[2].trim()];
                      }
                      return [line];
                    })
                    .filter((l) => l.toLowerCase() !== clientName.trim().toLowerCase())
                    .map((l, i) => (
                      <div key={i}>{l}</div>
                    ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">Objet de la facture</label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-lg border-slate-300 p-2 border bg-white"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Acompte déduit (€)</label>
              <input
                type="text"
                value={advance}
                onChange={(e) => setAdvance(e.target.value)}
                className="w-full rounded-lg border-slate-300 p-2 border bg-white"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800">Lignes du tableau de facturation</span>
              <button
                type="button"
                onClick={() =>
                  setLines([
                    ...lines,
                    { id: `line-new-${Date.now()}`, description: 'Expertise contradictoire', quantity: '1', time_spent: '1', unit_price_ht: '190' },
                  ])
                }
                className="text-[#0f3854] hover:underline font-semibold inline-flex items-center space-x-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Ajouter une ligne</span>
              </button>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2 px-2.5 text-left">Objet</th>
                    <th className="py-2 px-2 text-center w-20">Qté</th>
                    <th className="py-2 px-2 text-center w-20">Tps (h)</th>
                    <th className="py-2 px-2 text-right w-28">Prix Unit. HT</th>
                    <th className="py-2 px-2.5 text-right w-28">Mt HT calculé</th>
                    <th className="py-2 px-2 w-8"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line, idx) => {
                    const q = parseFloat(String(line.quantity).replace(',', '.')) || 1;
                    const t = line.time_spent !== '' ? parseFloat(String(line.time_spent).replace(',', '.')) : null;
                    const u = parseFloat(String(line.unit_price_ht).replace(',', '.')) || 0;
                    const rowHT = Math.round((t !== null && !isNaN(t) ? q * t : q) * u * 100) / 100;

                    return (
                      <tr key={idx}>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={line.description || ''}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...copy[idx], description: e.target.value };
                              setLines(copy);
                            }}
                            className="w-full border border-slate-200 rounded px-2 py-1"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={line.quantity ?? ''}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...copy[idx], quantity: e.target.value };
                              setLines(copy);
                            }}
                            className="w-full border border-slate-200 rounded px-1.5 py-1 text-center"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={line.time_spent ?? ''}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...copy[idx], time_spent: e.target.value };
                              setLines(copy);
                            }}
                            placeholder="-"
                            className="w-full border border-slate-200 rounded px-1.5 py-1 text-center font-bold text-[#0f3854]"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={line.unit_price_ht ?? ''}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...copy[idx], unit_price_ht: e.target.value };
                              setLines(copy);
                            }}
                            className="w-full border border-slate-200 rounded px-1.5 py-1 text-right"
                          />
                        </td>
                        <td className="p-1.5 text-right font-bold text-slate-800 whitespace-nowrap">
                          {rowHT.toFixed(2).replace('.', ',')} €
                        </td>
                        <td className="p-1.5 text-center">
                          <button
                            type="button"
                            onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                            className="text-slate-400 hover:text-rose-600 cursor-pointer"
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <div className="text-xs text-slate-600 space-x-3">
              <span>HT : <strong className="text-slate-900">{computedHT.toFixed(2).replace('.', ',')} €</strong></span>
              <span>TVA : <strong>{computedTVA.toFixed(2).replace('.', ',')} €</strong></span>
              <span className="text-[#0f3854] font-extrabold">Net à payer : {computedNet.toFixed(2).replace('.', ',')} €</span>
            </div>
            <div className="flex justify-end space-x-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 border border-slate-300 rounded-lg text-slate-600 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-[#0f3854] hover:bg-[#16496d] disabled:opacity-50 text-white font-semibold rounded-lg cursor-pointer"
              >
                {saving ? 'Enregistrement…' : 'Enregistrer les modifications'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
