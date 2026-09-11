import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ProvisionOrchestrator, createProvisionPlan, StepHandler, ProvisionStep } from './index';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

describe('ProvisionOrchestrator', () => {
  let stateDir: string;
  let orchestrator: ProvisionOrchestrator;

  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-orchestrator-test-'));
    orchestrator = new ProvisionOrchestrator(stateDir);
  });

  afterEach(() => {
    fs.rmSync(stateDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  function createMockHandler(name: ProvisionStep): StepHandler {
    return {
      name,
      execute: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined)
    };
  }

  it('executes all steps in order for a new provision', async () => {
    const plan = createProvisionPlan({ name: 'test-app', domain: 'test', ticketArea: 'test' });

    // Register mock handlers
    const handlers = plan.steps.map((step) => createMockHandler(step));
    handlers.forEach((h) => orchestrator.registerStep(h));

    await orchestrator.executePlan(plan);

    // Verify execute was called in order
    for (const h of handlers) {
      expect(h.execute).toHaveBeenCalledTimes(1);
      expect(h.execute).toHaveBeenCalledWith(plan);
      expect(h.rollback).not.toHaveBeenCalled();
    }

    // Verify state file is saved with all steps
    const stateFile = path.join(stateDir, 'test-app.json');
    expect(fs.existsSync(stateFile)).toBe(true);
    const completedSteps = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    expect(completedSteps).toEqual(plan.steps);
  });

  it('triggers rollback in reverse order on failure', async () => {
    const plan = createProvisionPlan({ name: 'fail-app', domain: 'test', ticketArea: 'test' });

    const handlers = plan.steps.map((step) => createMockHandler(step));
    handlers.forEach((h) => orchestrator.registerStep(h));

    // Make step 4 ('create-agent') fail
    const failingStepIndex = 3;
    handlers[failingStepIndex].execute = vi.fn().mockRejectedValue(new Error('Step 4 failed'));

    await expect(orchestrator.executePlan(plan)).rejects.toThrow('Step 4 failed');

    // Steps before the failure should have been executed
    for (let i = 0; i < failingStepIndex; i++) {
      expect(handlers[i].execute).toHaveBeenCalledTimes(1);
    }

    // Failing step should have been attempted
    expect(handlers[failingStepIndex].execute).toHaveBeenCalledTimes(1);

    // Steps after failure should not be executed
    for (let i = failingStepIndex + 1; i < handlers.length; i++) {
      expect(handlers[i].execute).not.toHaveBeenCalled();
    }

    // Rollback should be called for completed steps in reverse order (3, 2, 1)
    // The failing step is not rolled back since it wasn't completed (didn't finish successfully)
    for (let i = 0; i < failingStepIndex; i++) {
      expect(handlers[i].rollback).toHaveBeenCalledTimes(1);
    }
    expect(handlers[failingStepIndex].rollback).not.toHaveBeenCalled();

    // Verify state file reflects the rollback (empty because all completed were rolled back)
    const stateFile = path.join(stateDir, 'fail-app.json');
    const completedSteps = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    expect(completedSteps).toEqual([]);
  });

  it('skips existing resources on idempotent re-run', async () => {
    const plan = createProvisionPlan({ name: 'retry-app', domain: 'test', ticketArea: 'test' });

    // Simulate that the first 3 steps were already completed
    const preCompletedSteps = plan.steps.slice(0, 3);
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'retry-app.json'),
      JSON.stringify(preCompletedSteps),
      'utf8'
    );

    const handlers = plan.steps.map((step) => createMockHandler(step));
    handlers.forEach((h) => orchestrator.registerStep(h));

    await orchestrator.executePlan(plan);

    // First 3 steps should not be executed
    for (let i = 0; i < 3; i++) {
      expect(handlers[i].execute).not.toHaveBeenCalled();
    }

    // Remaining steps should be executed
    for (let i = 3; i < handlers.length; i++) {
      expect(handlers[i].execute).toHaveBeenCalledTimes(1);
    }

    // State file should contain all steps
    const stateFile = path.join(stateDir, 'retry-app.json');
    const completedSteps = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    expect(completedSteps).toEqual(plan.steps);
  });

  it('continues rolling back other steps even if one rollback fails', async () => {
    const plan = createProvisionPlan({
      name: 'rollback-fail-app',
      domain: 'test',
      ticketArea: 'test'
    });

    const handlers = plan.steps.map((step) => createMockHandler(step));
    handlers.forEach((h) => orchestrator.registerStep(h));

    // Step 3 ('scaffold') execute passes.
    // Step 4 ('create-agent') execute fails, triggering rollback of 3, 2, 1.
    const failingStepIndex = 3;
    handlers[failingStepIndex].execute = vi.fn().mockRejectedValue(new Error('Step 4 failed'));

    // Step 3 rollback fails.
    handlers[failingStepIndex - 1].rollback = vi
      .fn()
      .mockRejectedValue(new Error('Rollback 3 failed'));

    await expect(orchestrator.executePlan(plan)).rejects.toThrow('Step 4 failed');

    // Rollback for step 2 should still be called despite step 3 rollback failure.
    expect(handlers[failingStepIndex - 1].rollback).toHaveBeenCalledTimes(1); // step 3
    expect(handlers[failingStepIndex - 2].rollback).toHaveBeenCalledTimes(1); // step 2
    expect(handlers[0].rollback).toHaveBeenCalledTimes(1); // step 1

    // State file should still be updated (removed completed steps that were attempted to rollback)
    const stateFile = path.join(stateDir, 'rollback-fail-app.json');
    const completedSteps = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    expect(completedSteps).toEqual([]);
  });
});
