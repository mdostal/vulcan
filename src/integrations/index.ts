export const integrationNames = ['github', 'multica', 'auriga', 'metadata', 'consus'] as const;

export type IntegrationName = (typeof integrationNames)[number];

export * from './auriga';
export * from './metadata';
export * from './consus';
export * from './github';
export * from './multica';
