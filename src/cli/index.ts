#!/usr/bin/env node
import { Command } from 'commander';

import { createProvisionPlan } from '../orchestrator';
import { checkGodDrift } from './drift-check';
import { verifyGod, VerifyCommandOptions } from './verify';

const program = new Command();

program
  .name('vulcan')
  .description('Provision Pantheon repos, agents, routing, metadata, and knowledge homes.')
  .version('0.1.0');

program
  .command('provision')
  .description('Prepare the provisioning pipeline for a god or plugin.')
  .argument('<name>', 'god or plugin name to provision')
  .option('--domain <domain>', 'domain label for the provisioned capability', 'provisioning')
  .option('--ticket-area <area>', 'Auriga ticket area to hard-lock')
  .action((name: string, options: { domain: string; ticketArea?: string }) => {
    const plan = createProvisionPlan({
      name,
      domain: options.domain,
      ticketArea: options.ticketArea ?? name
    });

    console.log(JSON.stringify(plan, null, 2));
  });

program
  .command('verify')
  .description('Validate provisioned god bindings against the expected Vulcan manifest.')
  .argument('<name>', 'god name to verify')
  .option('--state-root <path>', 'directory containing routing, metadata, and .vulcan bindings')
  .option('--manifest <path>', 'expected binding manifest path')
  .option('--routing <path>', 'Auriga routing.yaml path')
  .option('--metadata <path>', 'gods.yaml metadata path')
  .action(async (name: string, options: VerifyCommandOptions) => {
    const result = await verifyGod(name, options);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  });

program
  .command('drift-check')
  .description('Report provisioned god bindings that diverged from the Vulcan manifest.')
  .argument('<name>', 'god name to check for drift')
  .option('--state-root <path>', 'directory containing routing, metadata, and .vulcan bindings')
  .option('--manifest <path>', 'expected binding manifest path')
  .option('--routing <path>', 'Auriga routing.yaml path')
  .option('--metadata <path>', 'gods.yaml metadata path')
  .action(async (name: string, options: VerifyCommandOptions) => {
    const result = await checkGodDrift(name, options);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
