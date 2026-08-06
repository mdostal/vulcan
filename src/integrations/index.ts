export const integrationNames = ['github', 'multica', 'auriga', 'metadata', 'consus'] as const;

export type IntegrationName = (typeof integrationNames)[number];
