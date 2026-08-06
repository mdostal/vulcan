#!/usr/bin/env node
import { Command } from 'commander';

import { createProvisionPlan } from '../orchestrator';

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

program.parse();
