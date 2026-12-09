import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchSkills, fetchSkill, updateSkill, deleteSkill, fetchSkillTrash, restoreSkill } from '../lib/api';

export function useSkills(enabled = true) {
  return useQuery({
    queryKey: ['skills'],
    queryFn: fetchSkills,
    enabled,
  });
}

export function useSkill(name: string | null) {
  return useQuery({
    queryKey: ['skill', name],
    queryFn: () => (name ? fetchSkill(name) : null),
    enabled: !!name,
  });
}

export function useUpdateSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, data }: { name: string; data: { content: string } }) => updateSkill(name, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['skills'] });
    },
  });
}

export function useDeleteSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteSkill,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['skills'] });
      qc.invalidateQueries({ queryKey: ['skillTrash'] });
    },
  });
}

export function useSkillTrash() {
  return useQuery({ queryKey: ['skillTrash'], queryFn: fetchSkillTrash });
}

export function useRestoreSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: restoreSkill,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['skills'] });
      qc.invalidateQueries({ queryKey: ['skillTrash'] });
    },
  });
}
