import {
  Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, MapPin, Sun, TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { Icon } from '../ui/Icon';
import { EXTERNAL_LINK } from './home-ui';
import { syncedWhen } from './today-model';
import type { HomeWeather } from '../../lib/types/home';

/** WMO weather code to a glyph (Open-Meteo's `weather_code`); the server sends the words. */
function weatherGlyph(code: number): LucideIcon {
  if (code === 0) return Sun;
  if (code <= 2) return CloudSun;
  if (code === 3) return Cloud;
  if (code === 45 || code === 48) return CloudFog;
  if (code >= 51 && code <= 57) return CloudDrizzle;
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return CloudRain;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return CloudSnow;
  if (code >= 95) return CloudLightning;
  return Cloud;
}

/** "48 degrees" with the degree sign (written as a char code so the source stays ASCII). */
const deg = (n: number) => `${Math.round(n)}${String.fromCharCode(176)}`;
const hourOf = (iso: string) => String(new Date(iso).getHours()).padStart(2, '0');
const BOX = 'flex items-center gap-3 px-3 py-2 rounded-xl border border-line bg-bg max-lg:w-full';

/**
 * The weather beside the greeting (Open-Meteo, no key; AC10). The whole card
 * opens the forecast page for the place. With no location known it says so,
 * and a failed read keeps the last forecast labelled with its own time.
 * The page hides it when weather is switched off in the settings.
 */
export function WeatherCard({ weather, loading, now }: { weather: HomeWeather | undefined; loading: boolean; now: Date }) {
  if (!weather) return loading ? <div className={`${BOX} skeleton h-14 w-56`} aria-busy="true" /> : null;
  const d = weather.data;

  if (!d) {
    if (!weather.noLocation && !weather.error) {
      return <div className={`${BOX} skeleton h-14 w-56`} aria-busy="true" aria-label="Weather not read yet" />;
    }
    return !weather.noLocation
      ? (
        <div className={BOX} title={weather.error ?? undefined}>
          <Icon icon={TriangleAlert} size="sm" className="text-warn" />
          <span className="flex flex-col min-w-0">
            <span className="text-body text-fg-2">Weather not read</span>
            <span className="text-cap text-fg-muted truncate">{weather.error}</span>
          </span>
        </div>
      )
      : (
        <div className={BOX}>
          <Icon icon={MapPin} size="sm" className="text-fg-muted" />
          <span className="flex flex-col min-w-0">
            <span className="text-body text-fg-2">No location yet</span>
            <span className="text-cap text-fg-muted">Share it from your phone, or set a place in Customize.</span>
          </span>
        </div>
      );
  }

  return (
    <a href={d.link} {...EXTERNAL_LINK} className={`${BOX} transition-press hover:bg-surface-2`} title={`Forecast for ${d.place}`}>
      <Icon icon={weatherGlyph(d.current.code)} size="md" className="text-fg-2" />
      <span className="flex flex-col">
        <span className="font-mono tabular-nums text-title font-medium text-fg">{deg(d.current.temp)}</span>
        <span className="text-cap text-fg-muted truncate max-w-32">{d.place}</span>
      </span>
      <span className="flex flex-col text-cap min-w-0">
        <span className="text-fg-2 truncate">{d.current.text}</span>
        <span className="font-mono tabular-nums text-fg-muted">H {deg(d.today.high)} L {deg(d.today.low)}</span>
        {weather.error && weather.asOf && (
          <span className="inline-flex items-center gap-1 text-warn" title={weather.error}>
            <Icon icon={TriangleAlert} size="xs" />as of <span className="font-mono tabular-nums">{syncedWhen(weather.asOf, now)}</span>
          </span>
        )}
      </span>
      {d.hours.length > 0 && (
        <span className="max-lg:hidden flex gap-2.5 ml-1 pl-3 border-l border-line" aria-label="Next hours">
          {d.hours.map((h) => (
            <span key={h.time} className="flex flex-col items-center gap-0.5 text-cap">
              <span className="font-mono tabular-nums text-fg-muted">{hourOf(h.time)}</span>
              <Icon icon={weatherGlyph(h.code)} size="xs" className="text-fg-2" />
              <span className="font-mono tabular-nums text-fg">{deg(h.temp)}</span>
            </span>
          ))}
        </span>
      )}
    </a>
  );
}
