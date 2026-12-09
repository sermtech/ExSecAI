import type { ReactNode } from 'react';
import { Bell, Plus, Search, Trash2, RotateCw, ScrollText, Pencil, Square, Play } from 'lucide-react';
import { Icon, type IconSize } from '../components/ui/Icon';
import { Button, type ButtonSize, type ButtonVariant } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Field, Input, Select, Textarea } from '../components/ui/Field';
import { ListRow } from '../components/ui/ListRow';
import { usePageTitle } from '../hooks/usePageTitle';

/**
 * Design gallery: one live specimen of every primitive in components/ui
 * (DESIGN-SYSTEM.md section 15, P2). Reachable by URL only, calls no API.
 */

const ICON_SIZES: IconSize[] = ['xs', 'sm', 'md', 'lg', 'auto'];
const BUTTON_VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'danger'];
const BUTTON_SIZES: ButtonSize[] = ['sm', 'md', 'lg'];
const TYPE_RAMP = ['text-micro', 'text-cap', 'text-body', 'text-lead', 'text-title', 'text-heading', 'text-display'] as const;

const noop = () => {};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="text-title text-fg mb-3">{title}</h2>
      {children}
    </section>
  );
}

const SERVICES = [
  { name: 'dashboard-server', state: 'running' },
  { name: 'trigger-daemon', state: 'running' },
  { name: 'terminal-host', state: 'stopped' },
  { name: 'voice-bridge', state: 'stopped' },
] as const;

export default function DesignGalleryPage() {
  usePageTitle('Design gallery');
  return (
    <div className="p-4 max-w-3xl mx-auto">
      <h1 className="text-heading text-fg mb-6">Design gallery</h1>

      <Section title="Icon">
        <div className="flex items-end gap-4 text-fg">
          {ICON_SIZES.map(size => (
            <div key={size} className="flex flex-col items-center gap-1">
              <Icon icon={Bell} size={size} />
              <span className="text-cap text-fg-2">{size}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Button">
        <div className="flex flex-col gap-3">
          {BUTTON_VARIANTS.map(variant => (
            <div key={variant} className="flex flex-wrap items-center gap-2">
              {BUTTON_SIZES.map(size => (
                <Button key={size} variant={variant} size={size} icon={Plus}>{variant} {size}</Button>
              ))}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button loading>Loading</Button>
            <Button disabled>Disabled</Button>
            <Button variant="primary" iconEnd={Search}>Icon at end</Button>
          </div>
        </div>
      </Section>

      <Section title="IconButton">
        <div className="flex flex-col gap-3">
          {(['ghost', 'secondary', 'primary'] as const).map(variant => (
            <div key={variant} className="flex items-center gap-2">
              <IconButton icon={Bell} label={`${variant} small`} variant={variant} size="sm" />
              <IconButton icon={Bell} label={`${variant} medium`} variant={variant} size="md" />
              <span className="text-cap text-fg-2">{variant}</span>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <IconButton icon={Bell} label="Pressed" pressed />
            <IconButton icon={Bell} label="With badge" badge />
          </div>
        </div>
      </Section>

      <Section title="Field">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" help="Shown in the sidebar.">
            <Input placeholder="Project name" />
          </Field>
          <Field label="Email" error="Enter a valid address.">
            <Input defaultValue="not-an-email" />
          </Field>
          <Field label="Harness" required>
            <Select defaultValue="pi">
              <option value="pi">pi</option>
              <option value="claude">claude</option>
            </Select>
          </Field>
          <Field label="Notes">
            <Textarea rows={3} placeholder="Anything else" />
          </Field>
        </div>
      </Section>

      <Section title="ListRow">
        <div className="rounded-md border border-line bg-surface">
          {SERVICES.map(s => {
            const running = s.state === 'running';
            return (
              <ListRow
                key={s.name}
                title={s.name}
                subtitle={s.state}
                leading={<span aria-hidden="true" className={`w-2 h-2 rounded-full ${running ? 'bg-ok' : 'bg-fg-muted'}`} />}
                primary={
                  running
                    ? <Button variant="danger" icon={Square} onClick={noop}>Stop</Button>
                    : <Button icon={Play} onClick={noop}>Start</Button>
                }
                actions={
                  running
                    ? [
                        { label: 'Restart', icon: RotateCw, onSelect: noop },
                        { label: 'Logs', icon: ScrollText, onSelect: noop },
                      ]
                    : [
                        { label: 'Edit', icon: Pencil, onSelect: noop },
                        { label: 'Delete', icon: Trash2, onSelect: noop, danger: true },
                      ]
                }
              />
            );
          })}
        </div>
      </Section>

      <Section title="Type ramp">
        <div className="flex flex-col gap-2">
          {TYPE_RAMP.map(step => (
            <p key={step} className={`${step} text-fg`}>{step} - The quick brown fox</p>
          ))}
        </div>
      </Section>
    </div>
  );
}
