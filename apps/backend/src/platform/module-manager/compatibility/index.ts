export {
  compareVersions,
  coreVersionRange,
  evaluateModuleCompatibility,
  planCoreUpgrade,
  getInstalledModulesCompatibilityForCoreVersion,
  getModuleCompatibility,
} from "./module-compatibility.service.js";
export type {
  ModuleCompatibilityResult,
  ModuleDependencyStatus,
  VersionComparison,
} from "./module-compatibility.service.js";
