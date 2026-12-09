/**
 * Which Voice group the Settings page shows, and the way in and out of it.
 *
 * The open group lives in the URL (`/settings?section=voice&voice=<group or
 * setting id>`), so the Settings search can open one setting, a link can name a
 * group, and Back leaves a group the way a pushed page is left. Opening PUSHES
 * a history entry; closing goes back when this page pushed it, and otherwise (a
 * deep link opened the group) drops the parameter in place.
 *
 * Read by the Voice section (VoiceSettingsCard) and by the Settings page, whose
 * phone back link says "Voice" and closes the group while one is open.
 */
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

/** The URL parameter naming the open group (or a setting inside one). */
export const VOICE_PARAM = 'voice';

export function useVoiceGroupNav() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const open = (id: string) => {
    const next = new URLSearchParams(params);
    next.set(VOICE_PARAM, id);
    setParams(next, { state: { voicePushed: true } });
  };
  const close = () => {
    if ((location.state as { voicePushed?: boolean } | null)?.voicePushed) {
      navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete(VOICE_PARAM);
    setParams(next, { replace: true });
  };

  return { target: params.get(VOICE_PARAM), open, close };
}
