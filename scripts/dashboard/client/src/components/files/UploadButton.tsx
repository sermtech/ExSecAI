import { useRef, type ChangeEvent } from 'react';
import { Upload, Loader2 } from 'lucide-react';

interface UploadButtonProps {
  onFiles: (files: File[]) => void;
  className?: string;
  disabled?: boolean;
  busy?: boolean;
}

/** Toolbar button that opens the OS file picker (multi-select) and emits files. */
export default function UploadButton({ onFiles, className, disabled, busy }: UploadButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length) onFiles(files);
    e.target.value = ''; // allow re-uploading the same file
  };

  return (
    <>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={disabled || busy}
        className={className}
        title="Upload files"
        aria-label="Upload files"
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
      </button>
      <input ref={inputRef} type="file" multiple hidden onChange={handleChange} />
    </>
  );
}
