import { TouchCheckbox } from '../ui/TouchCheckbox';

interface CheckboxFilterProps {
  label: string;
  options: string[];
  selected: string[];
  onChange: (selected: string[]) => void;
}

export function CheckboxFilter({ label, options, selected, onChange }: CheckboxFilterProps) {
  if (options.length === 0) return null;

  const handleToggle = (option: string) => {
    const newSelected = selected.includes(option)
      ? selected.filter(s => s !== option)
      : [...selected, option];
    onChange(newSelected);
  };

  return (
    <div className="space-y-1.5">
      <label className="text-cap font-medium text-fg-2">
        {label}
      </label>
      <div className="space-y-1">
        {options.map(option => (
          <label key={option} className="flex items-center gap-2 cursor-pointer group">
            <TouchCheckbox
              checked={selected.includes(option)}
              onChange={() => handleToggle(option)}
            />
            <span className="text-body text-fg-2 group-hover:text-fg transition-colors">
              {option}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
