export type ProvisionStep =
  | 'validate'
  | 'create-repo'
  | 'scaffold'
  | 'create-agent'
  | 'write-routing'
  | 'update-metadata'
  | 'register-consus'
  | 'finalize';

export interface ProvisionRequest {
  name: string;
  domain: string;
  ticketArea: string;
}

export interface ProvisionPlan {
  repo: string;
  agent: string;
  request: ProvisionRequest;
  steps: ProvisionStep[];
}

export interface StepHandler {
  name: ProvisionStep;
  execute: (plan: ProvisionPlan) => Promise<void>;
  rollback: (plan: ProvisionPlan) => Promise<void>;
}

const provisionSteps: ProvisionStep[] = [
  'validate',
  'create-repo',
  'scaffold',
  'create-agent',
  'write-routing',
  'update-metadata',
  'register-consus',
  'finalize'
];

export function createProvisionPlan(request: ProvisionRequest): ProvisionPlan {
  assertProvisionName(request.name);

  return {
    repo: `mdostal/${request.name}`,
    agent: `${request.name}-agent`,
    request,
    steps: [...provisionSteps]
  };
}

function assertProvisionName(name: string): void {
  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(name)) {
    throw new Error('Provision name must be kebab-case and start with a lowercase letter.');
  }
}

import pino from 'pino';
import fs from 'node:fs';
import path from 'node:path';

export const logger = pino({ name: 'vulcan-orchestrator', level: process.env.LOG_LEVEL || 'info' });

export class ProvisionOrchestrator {
  private handlers: Map<ProvisionStep, StepHandler> = new Map();
  private stateDir: string;

  constructor(stateDir = '.vulcan/state') {
    this.stateDir = stateDir;
  }

  private ensureStateDir() {
    if (!fs.existsSync(this.stateDir)) {
      fs.mkdirSync(this.stateDir, { recursive: true });
    }
  }

  registerStep(handler: StepHandler) {
    this.handlers.set(handler.name, handler);
  }

  private getStatePath(name: string): string {
    return path.join(this.stateDir, `${name}.json`);
  }

  private loadState(name: string): ProvisionStep[] {
    this.ensureStateDir();
    const statePath = this.getStatePath(name);
    if (fs.existsSync(statePath)) {
      return JSON.parse(fs.readFileSync(statePath, 'utf8'));
    }
    return [];
  }

  private saveState(name: string, completedSteps: ProvisionStep[]) {
    this.ensureStateDir();
    const statePath = this.getStatePath(name);
    fs.writeFileSync(statePath, JSON.stringify(completedSteps, null, 2), 'utf8');
  }

  async executePlan(plan: ProvisionPlan): Promise<void> {
    const { name } = plan.request;
    const completedSteps = this.loadState(name);
    const stepsToExecute = plan.steps.filter((step) => !completedSteps.includes(step));

    if (stepsToExecute.length === 0) {
      logger.info(`Plan for ${name} is already fully provisioned. Skipping.`);
      return;
    }

    logger.info(`Starting provision plan for ${name}`);
    const newlyCompleted: ProvisionStep[] = [];

    try {
      for (const step of stepsToExecute) {
        await this.executeStep(step, plan);
        completedSteps.push(step);
        newlyCompleted.push(step);
        this.saveState(name, completedSteps);
      }
      logger.info(`Provision plan for ${name} completed successfully.`);
    } catch (error) {
      logger.error(error, `Error during provision plan for ${name}. Rolling back...`);
      await this.rollbackSteps(newlyCompleted, plan, completedSteps);
      throw error;
    }
  }

  private async executeStep(step: ProvisionStep, plan: ProvisionPlan): Promise<void> {
    const handler = this.handlers.get(step);
    if (!handler) {
      throw new Error(`No handler registered for step: ${step}`);
    }
    logger.info(`Executing step: ${step}`);
    await handler.execute(plan);
  }

  private async rollbackSteps(
    stepsToRollback: ProvisionStep[],
    plan: ProvisionPlan,
    completedSteps: ProvisionStep[]
  ): Promise<void> {
    const { name } = plan.request;
    const reversed = [...stepsToRollback].reverse();

    for (const step of reversed) {
      const handler = this.handlers.get(step);
      if (handler) {
        logger.info(`Rolling back step: ${step}`);
        try {
          await handler.rollback(plan);
        } catch (rollbackError) {
          logger.error(rollbackError, `Failed to rollback step ${step}`);
        }

        const index = completedSteps.indexOf(step);
        if (index > -1) {
          completedSteps.splice(index, 1);
          this.saveState(name, completedSteps);
        }
      }
    }
  }
}
