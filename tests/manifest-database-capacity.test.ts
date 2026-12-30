import test from 'node:test';
import assert from 'node:assert/strict';
import {validateModuleManifest} from '../apps/backend/dist/platform/module-manager/manifests/manifest.service.js';
import {createModuleDatabaseRuntime} from '../apps/backend/dist/platform/module-manager/loader/module-database-runtime.js';
import type {ModuleManifestSummary} from '../apps/backend/src/platform/module-manager/types.js';

// Exact delegate names from the existing StueberlApp 0.0.6 Betriebsarten runtime
// built on 2026-12-30, not a generated list with only the same length.
// Runtime manifest SHA-256:
// 5a8d8fced969b321fd77314c74824f4f942990205c743860d3d00b0a18c50815
// These tests check manifest declarations, not database/model availability or
// acceptance of the separate app migration and signed installation package.
const stueberlDelegates = `
  accountingTransaction additive ageRestriction article
  articleCalculation articleMetrics articleStock articleTransaction
  articleVariant asset borrowableItem building
  cashBookEntry cashClosing cashClosingItem cashDrawer
  cashShiftReport checklist checklistItem checklistRun
  checklistRunItem consumptionStatistic container containerContent
  containerContentPrice containerDeposit containerElement containerModule
  containerModuleUsage containerStock containerUsage containerVersion
  contributionCategory contributionConflict contributionDuplicateCheck contributionDuplicateRule
  contributionPreference conversion conversionInput conversionOutput
  conversionTransaction crossContaminationRule dangerousCombinationWarning dataSource
  depositCalculation depositProduct depositStock depositTransaction
  depositType device dunningRun emergencyModuleLock
  emergencyPolicy errorFingerprint errorOccurrence event
  eventAnswer eventBenefitRule eventBenefitUsage eventContribution
  eventGuest eventMealOption eventMealSelection eventMenu
  eventMovieOption eventMovieVote eventNeed eventQuestion
  eventQuestionnaire eventRegistration eventRoomReservation eventSeatReservation
  featureFlag financeAccount financeCalculation financeCategory
  financeClosing financeEvent financePurpose financeReceipt
  financeReserve financeSession financeSessionEntry financeTaxRate
  financeTaxRule financeTransaction financeTransactionLine financeUsage
  fundTransaction infrastructureNode infrastructureService ingredient
  inventoryApproval inventoryCorrection inventoryDifference inventoryReport
  inventoryScope inventorySession inventorySnapshot inventoryStock
  invoice invoiceAuditSnapshot invoiceLine kitchenTicket
  kitchenTicketItem knowledgeArticle layoutPreset legacyTab
  legacyTabItem loan loanItem loanReturnCheck
  memberLedgerEntry memberLedgerReservation memberProductFavorite memberReimbursement
  membershipFee membershipFeeRun movie operation
  operationAssetUsage operationParticipant operationReport operationResourceUsage
  order orderGroup orderItem packageConversion
  packageType packagingAttribute packagingNode paymentMethod
  paymentTransaction performanceMetric periodArchive preOrder
  preOrderDemand preOrderItem priceList priceListItem
  printer procurement procurementFund procurementItem
  productAgeRestriction productArticleMapping productCalculation productCategory
  productCategoryImage productCategoryPreset productCategoryVisibility productContainer
  productDemandForecast productDeposit productImage productLoanConfig
  productMetrics productSalesRanking productStock productTasteTag
  productTransaction productVariant productVariantVersion productVersion
  productVersionAdditive productVersionAllergen productVersionIntolerance purchaseSuggestion
  purchaseSuggestionItem recipe recipeComment recipeIngredient
  recipeSpice recipeVersion recipeVote reconciliationIssue
  reconciliationRun reminder room roomLayout
  sandboxMapping seat serviceHealthCheck settlement
  shift shiftParticipant spice sponsorshipRecord
  stockReasonEntry storageLocation stueberlAccountOperation stueberlBatchMovement
  stueberlCapacityPlan stueberlDeliveryEvent stueberlDemandForecast stueberlExpectedDelivery
  stueberlGourmetActivity stueberlGourmetCookbook stueberlGourmetFood stueberlGourmetMealPlan
  stueberlGourmetRecipe stueberlGourmetSettings stueberlGourmetShopping stueberlGourmetStock
  stueberlKontorCashPayment stueberlKontorInboxMessage stueberlKontorMemberCredit stueberlKontorOutboxMessage
  stueberlKontorReceivable stueberlLocalAccountCredit stueberlMemberAccount stueberlMemberDetails
  stueberlPersonAddress stueberlProduct stueberlProductBatch stueberlProductBatchState
  stueberlProductCommand stueberlProductStorage stueberlPurchaseDocument stueberlPurchaseInvoiceClaim
  stueberlPurchaseMovementLink stueberlPurchaseOrder stueberlPurchaseOrderLine stueberlPurchasePeriodSnapshot
  stueberlPurchaseValuationResolution stueberlPurchasingHistory stueberlPurchasingIntake stueberlPurchasingOperation
  stueberlPurchasingOriginalClaim stueberlRealtimeChange stueberlRealtimeOutboxEvent stueberlRealtimeState
  stueberlSalesConfiguration stueberlSalesConfigurationHistory stueberlSharedStockOutbox stueberlSharedStockState
  stueberlStockPlanning stueberlSupplierAccountEvent stueberlSupplierPrice stueberlSupplierProfile
  stueberlSupplierStatement stueberlSurfaceSetting supplier supplierArticle
  tab tabAssignment tabAssumption tabDepositReference
  tabEvent tabGroup table tableSeat
  tabLocation tabOrder tabSeat tabService
  tabSession tabSessionGroup tabSessionGroupEntry tabStockReference
  task tenant tenantEnvironment unit
  unitConversion workerPin workerProfile
`.trim().split(/\s+/);

function manifest(delegates: string[]) {
  return {
    key: 'app.stueberlapp',
    kind: 'app',
    name: 'StüberlApp',
    version: '0.0.6',
    metadata: {
      database: {mode: 'scoped-v1', domain: 'stueberl', delegates},
    },
  };
}

function assertValid(value: unknown) {
  const result = validateModuleManifest(value);
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.deepEqual(result.errors, []);
}

function assertInvalidDelegates(delegates: string[]) {
  const result = validateModuleManifest(manifest(delegates));
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('metadata.database.delegates ist ungültig.'));
}

test('the actual 267 StueberlApp delegates are accepted by the normal manifest validator', () => {
  assert.equal(stueberlDelegates.length, 267);
  assert.equal(new Set(stueberlDelegates).size, 267);
  assertValid(manifest(stueberlDelegates));
});

test('the previous 256-delegate boundary remains accepted', () => {
  assertValid(manifest(stueberlDelegates.slice(0, 256)));
});

test('scoped database declarations accept at most 512 unique delegate names', () => {
  const delegates = Array.from({length: 512}, (_, index) => `delegate${index}`);
  assertValid(manifest(delegates));
  assertInvalidDelegates([...delegates, 'delegate512']);
});

test('duplicate delegates are still rejected within the expanded boundary', () => {
  const duplicates = [...stueberlDelegates];
  duplicates[duplicates.length - 1] = duplicates[0]!;
  assertInvalidDelegates(duplicates);
});

test('empty or invalid delegate names remain rejected', () => {
  for (const delegates of [[], ['account', 'account '], ['account', 'Account'], ['account', 'account.findMany']]) {
    assertInvalidDelegates(delegates);
  }
});

test('unrelated manifest lists retain their 256-entry limit', () => {
  const provides = Array.from({length: 256}, (_, index) => `service.example${index}`);
  assertValid({...manifest(stueberlDelegates), provides});
  const result = validateModuleManifest({...manifest(stueberlDelegates), provides: [...provides, 'service.overflow']});
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('provides muss eine Liste eindeutiger Schlüssel sein.'));
});

test('the actual module runtime admits all 267 declared delegates and keeps scoped access', () => {
  const delegates = Object.fromEntries(stueberlDelegates.map(name => [name, {findMany: () => []}]));
  const runtime = createModuleDatabaseRuntime('app.stueberlapp', delegates,
    manifest(stueberlDelegates) as unknown as ModuleManifestSummary);
  assert.deepEqual(runtime.allowedDelegates, stueberlDelegates);
  assert.equal(typeof runtime.client['stueberlSurfaceSetting'].findMany, 'function');
  assert.throws(() => Reflect.get(runtime.client, 'account'), /MODULE_DATABASE_DELEGATE_DENIED/);
  assert.throws(() => Reflect.get(runtime.client, '$queryRawUnsafe'), /MODULE_DATABASE_DELEGATE_DENIED/);
});

test('the actual runtime boundary accepts 512 delegates and rejects 513', () => {
  const names = Array.from({length: 512}, (_, index) => `delegate${index}`);
  const client = Object.fromEntries(names.map(name => [name, {findMany: () => []}]));
  const runtime = createModuleDatabaseRuntime('app.stueberlapp', client,
    manifest(names) as unknown as ModuleManifestSummary);
  assert.equal(runtime.allowedDelegates.length, 512);
  assert.throws(() => createModuleDatabaseRuntime('app.stueberlapp', client,
    manifest([...names, 'delegate512']) as unknown as ModuleManifestSummary), /MODULE_DATABASE_DELEGATES_INVALID/);
});

