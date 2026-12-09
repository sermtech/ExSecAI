import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchWorkflows, fetchWorkflow, createWorkflow, updateWorkflow,
  deleteWorkflow, duplicateWorkflow, startWorkflow, stopWorkflow, resetWorkflow, generateWorkflow,
  fetchWorkflowBranches, fetchWorkflowAgents, updateWorkflowAgent,
  updateWorkflowSteering, updateWorkflowGuardrails, fetchWorkflowTemplates,
  fetchWorkflowLog, fetchWorkflowBranchLog, fetchWorkflowOutput, updateWorkflowBrief,
  fetchWorkflowLayout, rebuildWorkflow,
  pauseWorkflowBranch, stopWorkflowBranch, playWorkflowBranch, skipWorkflowBranch,
  resetWorkflowBranch,
  fetchWorkflowOutputContent, updateWorkflowOutputContent,
} from '../lib/api';
import type { Workflow } from '../lib/types';
import { useToast } from './useToast';
import { useDomainMutation } from './useDomainMutation';

const WORKFLOWS_KEY = ['workflows'] as const;
const WORKFLOW_KEY = ['workflow'] as const;

// --- Query hooks ---

export function useWorkflows() {
  return useQuery({ queryKey: [...WORKFLOWS_KEY], queryFn: fetchWorkflows, refetchInterval: 5000 });
}

export function useWorkflow(id: string) {
  return useQuery({
    queryKey: [...WORKFLOW_KEY, id],
    queryFn: () => fetchWorkflow(id),
    enabled: !!id,
    refetchInterval: 5000,
  });
}

export function useWorkflowBranches(id: string) {
  return useQuery({ queryKey: ['workflow-branches', id], queryFn: () => fetchWorkflowBranches(id), enabled: !!id, refetchInterval: 5000 });
}

export function useWorkflowAgents(id: string) {
  return useQuery({ queryKey: ['workflow-agents', id], queryFn: () => fetchWorkflowAgents(id), enabled: !!id });
}

export function useWorkflowLayout(id: string) {
  return useQuery({
    queryKey: ['workflow-layout', id],
    queryFn: () => fetchWorkflowLayout(id),
    enabled: !!id,
    staleTime: Infinity,
  });
}

export function useBranchAction() {
  return useDomainMutation(
    ({ action, wfId, branchId }: { action: 'pause' | 'stop' | 'play' | 'skip'; wfId: string; branchId: string }) => {
      const fns = { pause: pauseWorkflowBranch, stop: stopWorkflowBranch, play: playWorkflowBranch, skip: skipWorkflowBranch };
      return fns[action](wfId, branchId);
    },
    {
      invalidate: [WORKFLOWS_KEY, WORKFLOW_KEY, ['workflow-branches']],
      successMsg: 'Branch action applied',
      errorMsg: 'Branch action failed',
    },
  );
}

export function useResetBranch() {
  return useDomainMutation(
    ({ wfId, branchId, clearLog }: { wfId: string; branchId: string; clearLog?: boolean }) =>
      resetWorkflowBranch(wfId, branchId, { clearLog }),
    {
      invalidate: [WORKFLOWS_KEY, WORKFLOW_KEY, ['workflow-branches']],
      successMsg: 'Branch reset to pending',
      errorMsg: 'Failed to reset branch',
      successType: 'info',
    },
  );
}

export function useWorkflowTemplates() {
  return useQuery({ queryKey: ['workflow-templates'], queryFn: fetchWorkflowTemplates });
}

// --- Mutation hooks ---

export function useCreateWorkflow() {
  return useDomainMutation(createWorkflow, {
    invalidate: [WORKFLOWS_KEY],
    successMsg: 'Workflow created',
    errorMsg: 'Failed to create workflow',
  });
}

export function useUpdateWorkflow() {
  return useDomainMutation(
    ({ id, data }: { id: string; data: Partial<Workflow> }) => updateWorkflow(id, data),
    {
      invalidate: [WORKFLOWS_KEY, WORKFLOW_KEY],
      successMsg: 'Workflow saved',
      errorMsg: 'Failed to save workflow',
    },
  );
}

export function useDeleteWorkflow() {
  return useDomainMutation(deleteWorkflow, {
    invalidate: [WORKFLOWS_KEY],
    successMsg: 'Workflow deleted',
    errorMsg: 'Failed to delete workflow',
  });
}

export function useDuplicateWorkflow() {
  return useDomainMutation(
    ({ id, name }: { id: string; name: string }) => duplicateWorkflow(id, { name }),
    {
      invalidate: [WORKFLOWS_KEY],
      successMsg: 'Workflow duplicated',
      errorMsg: 'Failed to duplicate workflow',
    },
  );
}

export function useStartWorkflow() {
  return useDomainMutation(startWorkflow, {
    invalidate: [WORKFLOWS_KEY, WORKFLOW_KEY],
    successMsg: 'Workflow started',
    errorMsg: 'Failed to start workflow',
  });
}

export function useStopWorkflow() {
  return useDomainMutation(stopWorkflow, {
    invalidate: [WORKFLOWS_KEY, WORKFLOW_KEY],
    successMsg: 'Workflow stopped',
    errorMsg: 'Failed to stop workflow',
    successType: 'info',
  });
}

export function useResetWorkflow() {
  return useDomainMutation(
    ({ id, scope }: { id: string; scope?: 'failed' | 'all' }) => resetWorkflow(id, scope),
    {
      invalidate: [WORKFLOWS_KEY, WORKFLOW_KEY, ['workflow-branches']],
      successMsg: 'Workflow reset',
      errorMsg: 'Failed to reset workflow',
      successType: 'info',
    },
  );
}

export function useRebuildWorkflow() {
  return useDomainMutation(
    ({ id, preserveGuardrails }: { id: string; preserveGuardrails?: boolean }) =>
      rebuildWorkflow(id, { preserveGuardrails }),
    {
      invalidate: [WORKFLOWS_KEY, WORKFLOW_KEY, ['workflow-branches'], ['workflow-agents'], ['workflow-layout']],
      successMsg: 'Workflow rebuilt from brief',
      errorMsg: 'Failed to rebuild workflow',
    },
  );
}

export function useGenerateWorkflow() {
  return useDomainMutation(
    ({ id, force }: { id: string; force?: boolean }) => generateWorkflow(id, { force }),
    {
      invalidate: [WORKFLOWS_KEY, WORKFLOW_KEY],
      successMsg: 'Workflow generated from brief',
      errorMsg: 'Failed to generate workflow',
    },
  );
}

export function useBranchPrd(workflowId: string, branchId: string) {
  return useQuery({
    queryKey: ['workflow-branch-prd', workflowId, branchId],
    queryFn: () => fetchWorkflowOutputContent(workflowId, `branches/${branchId}/prd.md`),
    enabled: !!workflowId && !!branchId,
  });
}

export function useUpdateBranchPrd() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ workflowId, branchId, content }: { workflowId: string; branchId: string; content: string }) =>
      updateWorkflowOutputContent(workflowId, `branches/${branchId}/prd.md`, content),
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ['workflow-branch-prd', variables.workflowId, variables.branchId] });
      showToast('success', 'PRD saved');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to save PRD');
    },
  });
}

export function useUpdateWorkflowAgent() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ id, agentName, content }: { id: string; agentName: string; content: string }) =>
      updateWorkflowAgent(id, agentName, content),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['workflow-agents'] });
      showToast('success', 'Agent persona saved');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to save agent persona');
    },
  });
}

export function useUpdateWorkflowSteering() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ id, content }: { id: string; content: string }) =>
      updateWorkflowSteering(id, content),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: WORKFLOW_KEY });
      showToast('success', 'Steering updated');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to update steering');
    },
  });
}

export function useUpdateWorkflowGuardrails() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ id, content }: { id: string; content: string }) =>
      updateWorkflowGuardrails(id, content),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: WORKFLOW_KEY });
      showToast('success', 'Guardrails updated');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to update guardrails');
    },
  });
}

export function useWorkflowLog(id: string, polling: boolean) {
  return useQuery({
    queryKey: ['workflow-log', id],
    queryFn: () => fetchWorkflowLog(id),
    enabled: !!id,
    refetchInterval: polling ? 3000 : false,
  });
}

export function useWorkflowOutput(id: string, isRunning: boolean) {
  return useQuery({
    queryKey: ['workflow-output', id],
    queryFn: () => fetchWorkflowOutput(id),
    enabled: !!id,
    refetchInterval: isRunning ? 10000 : false,
  });
}

export function useUpdateWorkflowBrief() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: ({ id, content }: { id: string; content: string }) =>
      updateWorkflowBrief(id, content),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: WORKFLOW_KEY });
      showToast('success', 'Brief saved');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to save brief');
    },
  });
}

export function useWorkflowBranchLog(workflowId: string, branchId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['workflow-branch-log', workflowId, branchId],
    queryFn: () => fetchWorkflowBranchLog(workflowId, branchId),
    enabled: !!workflowId && !!branchId && enabled,
    refetchInterval: enabled ? 3000 : false,
  });
}
