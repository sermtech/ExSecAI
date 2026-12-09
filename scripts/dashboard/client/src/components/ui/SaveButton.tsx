import { Save } from 'lucide-react';
import { Button } from './Button';

/** Save button that is disabled until the form is dirty; shows a saving state. */
export function SaveButton({ dirty, isPending, onClick }: {
  dirty: boolean;
  isPending: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant={dirty ? 'primary' : 'secondary'}
      size="sm"
      icon={Save}
      onClick={onClick}
      disabled={!dirty || isPending}
      className="font-semibold"
    >
      {isPending ? 'Saving...' : 'Save'}
    </Button>
  );
}
