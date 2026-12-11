import React, { useState, useRef } from 'react';
import { UploadCloud, Paperclip, X } from 'lucide-react';

interface ReceiptDropzoneProps {
  file: File | null;
  onChange: (file: File | null) => void;
  accept?: string;
  label?: string;
  hint?: string;
  compact?: boolean;
}

export const ReceiptDropzone: React.FC<ReceiptDropzoneProps> = ({
  file,
  onChange,
  accept = 'image/*,application/pdf',
  label = 'Glissez-déposez un justificatif (PDF ou photo) ou cliquez pour parcourir',
  hint,
  compact = false,
}) => {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const dropped = e.dataTransfer?.files?.[0];
    if (dropped) {
      onChange(dropped);
    }
  };

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onClick={() => inputRef.current?.click()}
      className={`rounded-xl border-2 border-dashed transition-colors cursor-pointer ${
        dragging
          ? 'border-[#0f3854] bg-sky-100/70'
          : file
          ? 'border-emerald-300 bg-emerald-50/50'
          : 'border-sky-200 hover:border-[#0f3854] bg-sky-50/50'
      } ${compact ? 'p-2.5' : 'p-3.5'}`}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files?.[0] || null;
          onChange(picked);
          e.target.value = '';
        }}
      />

      {file ? (
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0 text-emerald-800 font-semibold">
            <Paperclip className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{file.name}</span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange(null);
            }}
            className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer shrink-0"
            title="Retirer le fichier"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2.5 text-left">
          <div className="w-8 h-8 rounded-lg bg-white border border-sky-200 flex items-center justify-center text-[#0f3854] shrink-0">
            <UploadCloud className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <span className="block text-xs font-semibold text-[#0f3854]">
              {dragging ? 'Déposez votre fichier ici…' : label}
            </span>
            {hint && <span className="block text-[10px] text-slate-500 mt-0.5">{hint}</span>}
          </div>
        </div>
      )}
    </div>
  );
};
