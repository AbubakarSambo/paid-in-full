import { useRef } from 'react'
import { toast } from 'sonner'
import { Paperclip, X } from 'lucide-react'

const MAX_BYTES = 10 * 1024 * 1024

/** Picks files to upload once the record they belong to has been saved. */
export function FilePick({ files, onChange, label }: { files: File[]; onChange: (f: File[]) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className="inline-flex items-center gap-1 text-[11px] font-semibold text-gold hover:underline" onClick={() => ref.current?.click()}>
        <Paperclip size={12} /> {label}
      </button>
      {files.map((f, i) => (
        <span key={i} className="inline-flex items-center gap-1 rounded-md bg-surface2 px-1.5 py-0.5 text-[11px]">
          {f.name}
          <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))} className="text-text-muted hover:text-red" aria-label={`Remove ${f.name}`}>
            <X size={10} />
          </button>
        </span>
      ))}
      <input
        ref={ref}
        type="file"
        multiple
        accept="application/pdf,image/*"
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (picked.some((f) => f.size > MAX_BYTES)) toast.error('Files must be 10 MB or smaller')
          onChange([...files, ...picked.filter((f) => f.size <= MAX_BYTES)])
        }}
      />
    </div>
  )
}
