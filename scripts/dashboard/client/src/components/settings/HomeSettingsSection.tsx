import { SettingsBlock, SettingsSection } from './SettingsBlock';
import { HomeSettingsForm } from '../home/HomeSettingsForm';
import { useHomeSnapshot } from '../../hooks/useHome';

/**
 * Settings > Home: the same `HomeSettingsForm` the Customize sheet on Home
 * opens (spec docs/plans/2026-10-28-home-today.md D8). It saves itself, like
 * every section (no page-level Save). Seeded from `GET /api/home`'s effective
 * settings, so a field left at its default shows the default.
 */
export function HomeSettingsSection() {
  const q = useHomeSnapshot();
  return (
    <SettingsSection id="home" title="Home" description="What Home shows and when it reads Google.">
      <SettingsBlock setting="homePage">
        {q.data
          ? <HomeSettingsForm settings={q.data.settings} accounts={q.data.google.accounts} taskLists={q.data.google.taskLists} />
          : q.isError
            ? <p role="alert" className="text-body text-err">Couldn&apos;t load the Home settings. Is the server up to date?</p>
            : <div className="skeleton h-24 w-full rounded" aria-busy="true" />}
      </SettingsBlock>
    </SettingsSection>
  );
}
