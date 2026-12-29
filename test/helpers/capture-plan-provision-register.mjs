// --import entry for the planProvision capture hooks (see capture-plan-provision-hooks.mjs).
import { register } from 'node:module';
register('./capture-plan-provision-hooks.mjs', import.meta.url);
