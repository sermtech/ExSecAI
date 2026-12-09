import type { FactoryStageStatus } from './task';

export interface ChatFactoryConfig {
  multiagent: boolean;
  planning: boolean;
  evaluation: boolean;
  checkpoints: boolean;
  skill_extraction: boolean;
  model_per_role: boolean;
}

export interface ChatFactoryStage {
  stage: string;
  status: FactoryStageStatus;
  detail?: string;
}
