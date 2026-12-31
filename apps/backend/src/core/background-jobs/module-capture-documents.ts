import {
  CAPTURE_DOCUMENTS_CONTRACT, captureDocumentSubmissionSchema, captureDocumentCommandSchema,
  captureDocumentTaskSummarySchema, captureDocumentArtifactSchema,
} from '@bonni/capture-contracts';
import {
  MODULE_SERVICES_VERSION, validateModuleServicesManifest, type ModuleServicesPort,
} from '../module-services/module-services-runtime.js';

const operations = ['enqueue', 'detail', 'resume', 'cancel', 'artifact'] as const;
export type CaptureDocumentsOperation = typeof operations[number];
export type ModuleCaptureDocumentsOptions = Readonly<{
  /** The caller's actual staged Core port, never the provider or a socket client. */
  moduleServices?: ModuleServicesPort;
  manifest?: Record<string, any> | null;
}>;
function failure(code: string, statusCode: number): never {
  throw Object.assign(new Error(code), { code, statusCode });
}
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// The shared transport schemas include the authority reference added later by
// Capture's Core bridge. Use them unchanged, including their aggregate-size
// refinements, to validate the module payload. This nil marker is discarded
// before dispatch: it is never issued, persisted, sent or accepted as authority.
const validationReference = Object.freeze({ schema: 'bonni.processing-reference/v1' as const, id: '00000000-0000-0000-0000-000000000000' });
function parseInput(operation: CaptureDocumentsOperation, input: unknown): Record<string, unknown> {
  if (!record(input) || 'authorizationRef' in input) failure('PDF_DOCUMENTS_INPUT_INVALID', 400);
  const parsed = (operation === 'enqueue' ? captureDocumentSubmissionSchema : captureDocumentCommandSchema)
    .safeParse({ ...input, authorizationRef: validationReference });
  if (!parsed.success) failure('PDF_DOCUMENTS_INPUT_INVALID', 400);
  const { authorizationRef: _reference, ...payload } = parsed.data;
  return payload;
}

/** An optional forwarding capability, not a document processor or a second
 * queue. The manifest and the real staged registry must both authorize the
 * call; only the existing Capture bridge can mint processing references. */
export function createModuleCaptureDocuments(moduleKey: string, options: ModuleCaptureDocumentsOptions, assertActive: () => void) {
  const { moduleServices, manifest } = options;
  if (!moduleServices || !manifest) return null;
  if (moduleKey !== 'app.kontorapp' || manifest.key !== moduleKey || moduleServices.contractVersion !== MODULE_SERVICES_VERSION
    || validateModuleServicesManifest(manifest).length) failure('PDF_DOCUMENTS_DECLARATION_INVALID', 500);
  const declared = manifest.metadata?.moduleServices?.consumes?.find((use: Record<string, unknown>) =>
    use.provider === 'addon.capture' && use.id === 'documents' && use.version === CAPTURE_DOCUMENTS_CONTRACT);
  if (!declared) return null;
  const pending = new Set<Promise<unknown>>();
  let stopping = false, closing: Promise<void> | undefined;
  const assertAvailable = () => { assertActive(); if (stopping) failure('PDF_MODULE_INACTIVE', 503); };
  async function invoke(operation: CaptureDocumentsOperation, input: unknown) {
    assertAvailable();
    if (!operations.includes(operation)) failure('PDF_DOCUMENTS_OPERATION_INVALID', 400);
    const payload = parseInput(operation, input);
    // Do not synthesize a context or permission here. Registry.invoke binds
    // the original payload, verified request identity, session and lifecycle;
    // Capture's existing processing authority rereads current Core rights.
    const value = await moduleServices!.invoke('addon.capture', 'documents', CAPTURE_DOCUMENTS_CONTRACT, operation, payload);
    assertAvailable();
    const parsed = (operation === 'artifact' ? captureDocumentArtifactSchema : captureDocumentTaskSummarySchema).safeParse(value);
    if (!parsed.success) failure('PDF_DOCUMENTS_RESULT_INVALID', 502);
    if (operation !== 'enqueue' && parsed.data.id !== payload.id) failure('PDF_DOCUMENTS_RESULT_INVALID', 502);
    return parsed.data;
  }
  return Object.freeze({
    invokeDocuments(operation: CaptureDocumentsOperation, input: unknown) {
      const work = invoke(operation, input);
      pending.add(work);
      void work.finally(() => pending.delete(work)).catch(() => {});
      return work;
    },
    close() {
      stopping = true;
      // Registry disposal revokes the underlying Core-bound contexts. Wait for
      // every admitted call to settle before reporting this transport drained.
      return closing ??= Promise.allSettled([...pending]).then(() => undefined);
    },
  });
}
