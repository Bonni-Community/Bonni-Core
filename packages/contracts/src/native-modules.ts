/** Startup-only in-process capability, issued exclusively by the approved
 * First-Party loader. This is not a JSON/HTTP endpoint or a new listener.
 * TModule is a Nest Type/DynamicModule and TAdmission is the host HTTP
 * admission callback type. Generic parameters keep the SDK framework-neutral.
 */
export const NATIVE_MODULES_CONTRACT_VERSION = 'bonni.native-modules/v1' as const;
export type NativeModulesPort<TModule = unknown, TAdmission = unknown> = Readonly<{
  contractVersion: typeof NATIVE_MODULES_CONTRACT_VERSION;
  register(input: { module: TModule; admission: TAdmission }): void;
}>;
