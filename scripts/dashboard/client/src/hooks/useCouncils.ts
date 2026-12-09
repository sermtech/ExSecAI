import { useQuery } from '@tanstack/react-query';
import { useSSEBackedQuery } from './useSSESnapshot';
import { useDomainMutation } from './useDomainMutation';
import { STREAM_TOPICS } from '../lib/stream-topics';
import {
  fetchCouncils, fetchCouncil, fetchCouncilTemplates,
  createCouncil, createCouncilFromConfig, updateCouncil, deleteCouncil,
  startCouncil, stopCouncil, continueCouncil, injectCouncil, suggestCouncilPanel, saveCouncilAsTemplate,
  exportCouncilVerdict, scheduleCouncil, unscheduleCouncil,
} from '../lib/api/councils';
import type { CouncilSummary, UpdateCouncilInput } from '../lib/types';

const COUNCILS_KEY = ['councils'] as const;
const COUNCIL_KEY = ['council'] as const;
const TEMPLATES_KEY = ['council-templates'] as const;

export function useCouncils() {
  return useSSEBackedQuery<CouncilSummary[]>({
    queryKey: [...COUNCILS_KEY],
    queryFn: fetchCouncils,
    topic: STREAM_TOPICS.councils,
  });
}

export function useCouncil(id: string | null) {
  return useQuery({
    queryKey: [...COUNCIL_KEY, id ?? ''],
    queryFn: () => fetchCouncil(id as string),
    enabled: !!id,
  });
}

export function useCouncilTemplates() {
  return useQuery({ queryKey: [...TEMPLATES_KEY], queryFn: fetchCouncilTemplates });
}

export function useCreateCouncil() {
  return useDomainMutation(createCouncil, {
    invalidate: [COUNCILS_KEY], successMsg: 'Council created', errorMsg: 'Failed to create council',
  });
}

export function useCreateCouncilFromConfig() {
  return useDomainMutation((config: unknown) => createCouncilFromConfig(config), {
    invalidate: [COUNCILS_KEY], successMsg: 'Council created', errorMsg: 'Failed to create council',
  });
}

export function useUpdateCouncil() {
  return useDomainMutation(
    ({ id, patch }: { id: string; patch: UpdateCouncilInput }) => updateCouncil(id, patch),
    { invalidate: [COUNCILS_KEY, COUNCIL_KEY], successMsg: 'Council updated', errorMsg: 'Failed to update council' },
  );
}

export function useDeleteCouncil() {
  return useDomainMutation(deleteCouncil, {
    invalidate: [COUNCILS_KEY], successMsg: 'Council deleted', errorMsg: 'Failed to delete council',
  });
}

export function useStartCouncil() {
  return useDomainMutation(startCouncil, {
    invalidate: [COUNCILS_KEY, COUNCIL_KEY], successMsg: 'Council started', errorMsg: 'Failed to start council',
  });
}

export function useStopCouncil() {
  return useDomainMutation(stopCouncil, {
    invalidate: [COUNCILS_KEY, COUNCIL_KEY], successMsg: 'Stopping council', successType: 'info', errorMsg: 'Failed to stop council',
  });
}

export function useContinueCouncil() {
  return useDomainMutation(
    ({ id, message, rounds }: { id: string; message?: string; rounds: number }) => continueCouncil(id, message || '', rounds),
    { invalidate: [COUNCILS_KEY, COUNCIL_KEY], successMsg: 'Continuing the deliberation', successType: 'info', errorMsg: 'Failed to continue' },
  );
}

export function useInjectCouncil() {
  return useDomainMutation(
    ({ id, content, sender }: { id: string; content: string; sender?: string }) => injectCouncil(id, content, sender),
    { invalidate: [], successMsg: 'Added to the discussion', successType: 'info', errorMsg: 'Failed to add your voice' },
  );
}

export function useSuggestPanel() {
  return useDomainMutation((question: string) => suggestCouncilPanel(question), {
    invalidate: [], successMsg: 'Suggested a panel', successType: 'info', errorMsg: 'Could not suggest a panel',
  });
}

export function useSaveCouncilAsTemplate() {
  return useDomainMutation(
    ({ id, name }: { id: string; name: string }) => saveCouncilAsTemplate(id, name),
    { invalidate: [TEMPLATES_KEY], successMsg: 'Saved as template', errorMsg: 'Failed to save template' },
  );
}

export function useExportCouncilVerdict() {
  return useDomainMutation((id: string) => exportCouncilVerdict(id), {
    invalidate: [], successMsg: 'Verdict saved to memory', errorMsg: 'Failed to save verdict',
  });
}

export function useScheduleCouncil() {
  return useDomainMutation(
    ({ id, schedule }: { id: string; schedule: string }) => scheduleCouncil(id, schedule),
    { invalidate: [COUNCILS_KEY, COUNCIL_KEY], successMsg: 'Council scheduled', errorMsg: 'Failed to schedule council' },
  );
}

export function useUnscheduleCouncil() {
  return useDomainMutation((id: string) => unscheduleCouncil(id), {
    invalidate: [COUNCILS_KEY, COUNCIL_KEY], successMsg: 'Schedule removed', successType: 'info', errorMsg: 'Failed to remove schedule',
  });
}
