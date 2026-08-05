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
