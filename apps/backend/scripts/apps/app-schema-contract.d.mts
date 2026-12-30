import type { BinaryLike } from 'node:crypto';
import type { AppSchemaContract, AppSchemaUpgradeMigration } from './app-schema-upgrade.mjs';
export const upgradeSchema: 'bonni.app-schema-upgrade/v1';
export function quote(value: string): string;
export function digest(value: BinaryLike): string;
export function fail(code: string, detail?: string, issues?: unknown): never;
export function appSchemaUpgradeConnection(runtimeUrl: string, maintenanceUrl: string, domain: string): string;
export function validateSchemaPlan(plan: unknown, contract: unknown, context: { moduleKey: string; domain: string }): AppSchemaContract;
export function readAppSchemaUpgrade(appRoot: string, moduleKey: string, database: unknown): Promise<AppSchemaUpgradeMigration | null>;
