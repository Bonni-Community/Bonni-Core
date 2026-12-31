export interface AuthPolicyClient {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, any>[] }>;
}
export const emergencyAuthPrivileges: Readonly<Record<string, { insert?: readonly string[]; update?: readonly string[] }>>;
export function emergencyAuthError(code: string): Error & { code: string; statusCode: 503 };
export function readEmergencyAuthDatabaseUrl(environment?: NodeJS.ProcessEnv): Promise<string>;
export function validateEmergencyAuthTarget(authoritativeUrl: string, authenticationUrl: string): Readonly<{ role: string; host: string; port: string; database: string; schema: 'core' }>;
export function assertEmergencyAuthPrivileges(client: AuthPolicyClient, expectedRole: string): Promise<{ role: string }>;
export function provisionEmergencyAuthRole(options: { client: AuthPolicyClient; authenticationUrl: string; authoritativeUrl: string }): Promise<{ role: string }>;
