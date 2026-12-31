import { connectBarOpenTabsRealtime } from './barOpenTabsRealtime.js';
import { connectBarRealtime } from './barRealtime.js';
import {openWorksLicense} from "./worksLicense.ts";
import { PROGRAM_SESSION_CAPABILITY } from "./programSessionsHost.js";
import { MODULE_DIAGNOSTIC_MESSAGE, MODULE_DIAGNOSTIC_CAPABILITY, createModuleDiagnosticReporter } from "../diagnostics/moduleDiagnostics.js";
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { MODULE_OUTBOX_REQUEST, MODULE_OUTBOX_CAPABILITY, handleModuleOutbox } from "./moduleOutbox.js";
import { BONNI_CORE_VERSION } from "../version.js";
import { MODULE_DIALOG_REQUEST, MODULE_DIALOG_CAPABILITY, createModuleDialogHandler } from "./moduleDialogs.js";
import {MODULE_MEDIA_REQUEST,MODULE_MEDIA_CAPABILITY,registerMediaContext,mediaEntries,changeMedia} from './moduleMediaQueue.ts';
import {openMediaCapture} from './moduleMediaCapture.tsx';
import "./FeatureModuleHost.css";

import FeatureModuleUnavailable from "./FeatureModuleUnavailable.jsx";
import { messengerTarget } from "../addons/messengerNavigation.js";
import {
  fetchFeatureModule,
  featureModuleDisplayName,
  featureModuleIntegration,
  featureModuleOpaqueSandbox,
  featureModuleRpcContract,
  featureModuleRuntimeEntry,
  featureModuleSandboxCapabilities,
  featureModuleTransport,
  isFeatureModuleActive,
  verifyFeatureModuleEntry,
} from "./featureModuleApi.js";
import {
  createOpaqueRpcSessionId,
  executeOpaqueModuleRpc,
  isTrustedOpaqueModuleMessage,
  normalizeSameOriginNavigationUrl,
  OPAQUE_RPC_CANCEL,
  OPAQUE_RPC_REQUEST,
  OPAQUE_RPC_RESPONSE,
  OPAQUE_RPC_TRANSPORT,
  sanitizeOpaqueModuleContext,
  validateOpaqueRpcRequest,
  withOpaqueRpcSession,
} from "./opaqueModuleRpc.js";

class FeatureModuleErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(previousProps) {
    if (previousProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return this.props.fallback(this.state.error);
    }

    return this.props.children;
  }
}

function createLazyComponent(entry, exportName = "default") {
  return lazy(async () => {
    const loaded = await import(/* @vite-ignore */ entry);
    const ComponentToRender = loaded?.[exportName] || loaded?.default;

    if (!ComponentToRender) {
      throw new Error(`Frontend-Export "${exportName}" wurde in ${entry} nicht gefunden.`);
    }

    return { default: ComponentToRender };
  });
}

export function FeatureModuleFrame({
  entry,
  moduleId,
  token,
  user,
  shell,
  branding,
  activeWorkspace,
  allowedWorkspaces,
  onChangeWorkspace,
  onLogout,
  onBack,
  onOpenControlCenter,
  onOpenMySettings,
  onOpenDashboard,
  onOpenMyDocuments,
  onOpenMembers,
  onOpenProgramCatalog,
  onOpenProgramSession,
  memberSection,
  transport,
  rpcContract,
  sandboxCapabilities,
  moduleVersion,
}) {
  const frameRef = useRef(null);
  const activeRequestsRef = useRef(new Map());
  const contextRef = useRef(null);
  const actionHandlersRef = useRef(null);
  const lastContextSignatureRef = useRef("");
  useEffect(() => {
    if (moduleId !== 'app.stueberlapp' || !token) return;
    const releaseV1 = connectBarRealtime({ token, onInvalidate: () => {
      frameRef.current?.contentWindow?.postMessage({ type: 'bonni:module-invalidated', moduleId }, '*');
    } });
    let closed = false, pending = null, refreshing = false;
    const post = (snapshot, requestId = null) => {
      if (!closed && snapshot) frameRef.current?.contentWindow?.postMessage({ type: 'bonni:realtime-snapshot', moduleId, snapshot, requestId }, '*');
    };
    const v2 = connectBarOpenTabsRealtime({ token, onSnapshot: snapshot => post(snapshot) });
    async function flush() {
      if (refreshing) return;
      refreshing = true;
      try {
        while (pending && !closed) {
          const requestId = pending; pending = null;
          try { post(await v2.refresh(), requestId); } catch { /* V1 remains available. */ }
        }
      } finally { refreshing = false; }
    }
    const request = event => {
      if (event.source !== frameRef.current?.contentWindow || event.data?.type !== 'bonni:realtime-refresh' || event.data?.moduleId !== moduleId || typeof event.data?.requestId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(event.data.requestId)) return;
      pending = event.data.requestId; void flush();
    };
    window.addEventListener('message', request);
    return () => { closed = true; pending = null; window.removeEventListener('message', request); v2.close(); releaseV1(); };
  }, [moduleId, token]);
  const opaqueRpc = transport === OPAQUE_RPC_TRANSPORT;
  const accountId = String(user?.accountId || user?.id || '');
  const rpcSessionId = useMemo(() => createOpaqueRpcSessionId(), [entry, moduleId, accountId]);
  const entryUrl = useMemo(() => (
    opaqueRpc
      ? withOpaqueRpcSession(entry, rpcSessionId, window.location.href)
      : new URL(entry, window.location.href)
  ), [entry, opaqueRpc, rpcSessionId]);
  const opaqueEntryAllowed = !opaqueRpc || entryUrl.origin === window.location.origin;
  const opaqueSandbox = useMemo(
    () => featureModuleOpaqueSandbox(sandboxCapabilities),
    [sandboxCapabilities],
  );

  contextRef.current = {
    token,
    user,
    shell,
    branding,
    activeWorkspace,
    allowedWorkspaces,
    memberSection,
  };
  actionHandlersRef.current = {
    onChangeWorkspace,
    onLogout,
    onBack,
    onOpenControlCenter,
    onOpenMySettings,
    onOpenDashboard,
    onOpenMyDocuments,
    onOpenMembers,
    onOpenProgramCatalog,
    onOpenProgramSession,
  };

  function postToFrame(message) {
    frameRef.current?.contentWindow?.postMessage(message, opaqueRpc ? "*" : entryUrl.origin);
  }

  function sendContext({ force = false } = {}) {
    const current = contextRef.current || {};
    const payload = opaqueRpc
      ? sanitizeOpaqueModuleContext({
          transport: OPAQUE_RPC_TRANSPORT,
          coreVersion: BONNI_CORE_VERSION,
          chatDock: { version: 1, navigationVersion: 1, triggerOwner: moduleId === "app.stueberlapp" ? "module" : "core" },
          diagnostics: MODULE_DIAGNOSTIC_CAPABILITY,
          programSessions: moduleId === "addon.docker" && actionHandlersRef.current?.onOpenProgramSession ? PROGRAM_SESSION_CAPABILITY : null,
          programCatalog: actionHandlersRef.current?.onOpenProgramCatalog ? { version: 1 } : null,
          dialogs: moduleId === "app.stueberlapp" ? MODULE_DIALOG_CAPABILITY : null,
          localOutbox: moduleId === "app.stueberlapp" ? MODULE_OUTBOX_CAPABILITY : null,
          mediaQueue: MODULE_MEDIA_CAPABILITY,
          user: current.user,
          shell: current.shell,
          branding: current.branding,
          activeWorkspace: current.activeWorkspace,
          allowedWorkspaces: current.allowedWorkspaces,
          memberSection: current.memberSection,
          canOpenMembers: Boolean(actionHandlersRef.current?.onOpenMembers),
          canOpenDashboard: Boolean(actionHandlersRef.current?.onOpenDashboard),
          canOpenMyDocuments: Boolean(actionHandlersRef.current?.onOpenMyDocuments),
        })
      : {
          token: current.token,
          user: current.user,
          shell: current.shell,
          branding: current.branding,
          activeWorkspace: current.activeWorkspace,
          allowedWorkspaces: current.allowedWorkspaces,
          memberSection: current.memberSection,
          canOpenMembers: Boolean(actionHandlersRef.current?.onOpenMembers),
          canOpenDashboard: Boolean(actionHandlersRef.current?.onOpenDashboard),
          canOpenMyDocuments: Boolean(actionHandlersRef.current?.onOpenMyDocuments),
        };
    const signature = JSON.stringify(payload);

    if (!force && signature === lastContextSignatureRef.current) return;
    lastContextSignatureRef.current = signature;

    postToFrame({
      type: "bonni:module-context",
      moduleId,
      ...(opaqueRpc ? { rpcSessionId } : {}),
      payload,
    });
  }

  function probeOpaqueFrame() {
    if (!opaqueRpc) return;
    postToFrame({
      type: "bonni:module-probe",
      moduleId,
      rpcSessionId,
    });
  }

  useEffect(() => {
    const activeRequests = activeRequestsRef.current;
    const captures = new Map();
    const mediaRequests = new Set();
    const diagnosticReporter = createModuleDiagnosticReporter({ moduleId, moduleVersion, getContext: () => contextRef.current });
    const handleDialog = createModuleDialogHandler({ moduleId, getContext: () => contextRef.current });

    function sendOpaqueResponse(requestId, result) {
      postToFrame({
        type: OPAQUE_RPC_RESPONSE,
        moduleId,
        rpcSessionId,
        requestId,
        ...result,
      });
    }

    async function handleOpaqueRequest(data) {
      let request;
      try {
        request = validateOpaqueRpcRequest(data, {
          moduleId,
          rpcSessionId,
          contract: rpcContract,
        });
      } catch (error) {
        diagnosticReporter.report({operationId: globalThis.crypto?.randomUUID?.(), workflow:"app-request", phase:"request-rejected", code:error?.code, statusCode:Number(error?.status||400)});
        if (typeof data?.requestId === "string" && data.requestId.length <= 128) {
          sendOpaqueResponse(data.requestId, {
            ok: false,
            status: Number(error?.status || 400),
            payload: {
              code: error?.code || "RPC_REQUEST_INVALID",
              message: error?.message || "Ungültige Modul-RPC-Anfrage.",
            },
          });
        }
        return;
      }

      if (activeRequests.has(request.requestId)) {
        sendOpaqueResponse(request.requestId, {
          ok: false,
          status: 409,
          payload: { code: "RPC_REQUEST_DUPLICATE", message: "Diese RPC-Anfrage läuft bereits." },
        });
        return;
      }

      const requestState = {
        cancelled: false,
        controller: new AbortController(),
      };
      activeRequests.set(request.requestId, requestState);
      const trace = diagnosticReporter.start(request);
      const tracedRequest = trace.tracked && trace.operationId ? {...request, headers:{...request.headers, "x-bonni-operation-id":trace.operationId}} : request;
      const result = await executeOpaqueModuleRpc(tracedRequest, {
        token: contextRef.current?.token,
        signal: requestState.controller.signal,
      });
      diagnosticReporter.finish(trace, result, requestState.controller.signal.aborted);
      const current = activeRequests.get(request.requestId);
      activeRequests.delete(request.requestId);
      if (current && !current.cancelled) sendOpaqueResponse(request.requestId, result);
    }

    function handleModuleAction(data) {
      const action = data?.action;
      const handlers = actionHandlersRef.current || {};
      if (action === "open-program-session" && moduleId === "addon.docker") {
        void handlers.onOpenProgramSession?.(data?.payload?.url);
        return;
      }
      if (action === "open-program-catalog") {
        const view = data?.payload?.view;
        if (["installed", "catalog"].includes(view)) handlers.onOpenProgramCatalog?.(view);
        return;
      }
      if (action === "open-chat") {
        window.dispatchEvent(new CustomEvent("bonni:open-chat", {
          detail: messengerTarget(moduleId, rpcSessionId, data?.payload),
        }));
      }
      if (action === "logout") handlers.onLogout?.();
      if (action === "back") handlers.onBack?.();
      if (action === "open-control-center") handlers.onOpenControlCenter?.();
      if (action === "open-my-settings") handlers.onOpenMySettings?.();
      if (action === "open-dashboard") handlers.onOpenDashboard?.();
      if (action === "open-my-documents") handlers.onOpenMyDocuments?.();
      if (action === "open-members") handlers.onOpenMembers?.();
      if (action === "change-workspace") handlers.onChangeWorkspace?.(data?.payload?.workspace);
      if (opaqueRpc && action === "navigate") {
        const target = normalizeSameOriginNavigationUrl(data?.payload?.url, window.location.origin);
        if (target) window.location.assign(target);
      }
    }

    function receiveMessage(event) {
      if (opaqueRpc) {
        if (!isTrustedOpaqueModuleMessage(event, {
          frameWindow: frameRef.current?.contentWindow,
          moduleId,
          rpcSessionId,
        })) return;

        if (event.data?.type === "bonni:module-ready") {
          sendContext({ force: true });
          return;
        }
        if (event.data?.type === MODULE_DIAGNOSTIC_MESSAGE) {
          diagnosticReporter.report(event.data.event);
          return;
        }
        if (event.data?.type === OPAQUE_RPC_REQUEST) {
          handleOpaqueRequest(event.data);
          return;
        }
        if (event.data?.type === MODULE_DIALOG_REQUEST) {
          const result = handleDialog(event.data);
          if (typeof event.data.requestId === "string" && event.data.requestId.length <= 128) {
            sendOpaqueResponse(event.data.requestId, result);
          }
          return;
        }
        if (event.data?.type === "bonni:works-license-scan" && moduleId==="app.worksapp") {
          const {requestId}=event.data;
          if(typeof requestId!=="string"||!/^works-license-[a-f0-9-]{36}$/.test(requestId))return;
          const expected=contextRef.current?.token,frame=event.source;
          const current=()=>contextRef.current?.token===expected&&frameRef.current?.contentWindow===frame;
          const reply=(ok)=>{if(current())sendOpaqueResponse(requestId,{ok,status:ok?200:409,payload:{}});};
          if(!expected||!accountId||captures.size){reply(false);return;}
          const controller=new AbortController();
          captures.set(requestId,controller);
          void openWorksLicense(expected,controller.signal,current,()=>reply(true))
            .catch(()=>{if(!controller.signal.aborted)reply(false);})
            .finally(()=>captures.delete(requestId));
          return;
        }
        if (event.data?.type === MODULE_MEDIA_REQUEST) {
          const data=event.data,requestId=data.requestId,expectedToken=contextRef.current?.token,sourceFrame=event.source;
          if(typeof requestId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(requestId))return;
          if(mediaRequests.has(requestId)){sendOpaqueResponse(requestId,{ok:false,status:409,payload:{message:'Diese Fotoanfrage läuft bereits.'}});return;}
          mediaRequests.add(requestId);if(mediaRequests.size>256)mediaRequests.delete(mediaRequests.values().next().value);
          const controller=new AbortController(),context={...contextRef.current,moduleId,rpcContract};
          void(async()=>{try{
            registerMediaContext(context);let payload;
            if(data.media?.operation==='capture'){
              if(captures.size)throw new Error('Es ist bereits eine Kamera geöffnet.');
              captures.set(requestId,controller);payload=await openMediaCapture(context,data.media,controller.signal);
            }else if(data.media?.operation==='list')payload=await mediaEntries(context);
            else if(['retry','cancel'].includes(data.media?.operation)){await changeMedia(context,data.media.id,data.media.operation);payload={ok:true};}
            else throw new Error('Unbekannte Fotoanfrage.');
            return {ok:true,status:200,payload};
          }catch(error){return {ok:false,status:400,payload:{code:'MEDIA_QUEUE_FAILED',message:error?.message||'Die Fotoablage ist nicht verfügbar.'}};}
          finally{captures.delete(requestId);}})().then(result=>{if(contextRef.current?.token===expectedToken&&frameRef.current?.contentWindow===sourceFrame)sendOpaqueResponse(requestId,result);});
          return;
        }
        if (event.data?.type === MODULE_OUTBOX_REQUEST) {
          const expectedToken = contextRef.current?.token;
          const sourceFrame = event.source;
          void handleModuleOutbox(event.data, { ...contextRef.current, moduleId }).then(
            (payload) => ({ ok: true, status: 200, payload }),
            (error) => ({ ok: false, status: 400, payload: { code: error?.code || "OUTBOX_WRITE_FAILED",
              message: error?.message || "Die lokale Bestellablage ist nicht verfügbar." } }),
          ).then((result) => {
            if (contextRef.current?.token === expectedToken && frameRef.current?.contentWindow === sourceFrame) {
              sendOpaqueResponse(event.data.requestId, result);
            }
          });
          return;
        }
        if (event.data?.type === OPAQUE_RPC_CANCEL) {
          captures.get(event.data?.requestId)?.abort();
          const requestState = activeRequests.get(event.data?.requestId);
          if (requestState) {
            requestState.cancelled = true;
            requestState.controller.abort();
          }
          return;
        }
        if (event.data?.type === "bonni:module-action") handleModuleAction(event.data);
        return;
      }

      // Bestehende iframe-Module behalten ihren bisherigen Same-Origin-Vertrag.
      if (event.source !== frameRef.current?.contentWindow || event.origin !== entryUrl.origin) return;
      if (event.data?.type === "bonni:module-ready") sendContext({ force: true });
      if (event.data?.type === "bonni:module-action") handleModuleAction(event.data);
    }

    function receiveMessengerNavigation(event) {
      const detail = event.detail;
      if (detail?.moduleId !== moduleId || detail?.rpcSessionId !== rpcSessionId) return;
      postToFrame({ type: "bonni:messenger-navigation", moduleId, rpcSessionId,
        payload: { section: detail.section } });
    }

    window.addEventListener("message", receiveMessage);
    window.addEventListener("bonni:messenger-navigate", receiveMessengerNavigation);
    if (opaqueRpc) probeOpaqueFrame();
    else sendContext({ force: true });
    return () => {
      window.removeEventListener("message", receiveMessage);
      window.removeEventListener("bonni:messenger-navigate", receiveMessengerNavigation);
      diagnosticReporter.destroy();
      for (const requestState of activeRequests.values()) {
        requestState.cancelled = true;
        requestState.controller.abort();
      }
      activeRequests.clear();
      for(const controller of captures.values())controller.abort();
    };
  }, [
    entryUrl.origin,
    moduleId,
    moduleVersion,
    opaqueRpc,
    rpcContract,
    rpcSessionId,
  ]);

  useEffect(() => {
    sendContext();
  }, [token, user, shell, branding, activeWorkspace, allowedWorkspaces, memberSection, onOpenMembers, onOpenDashboard, onOpenMyDocuments, onOpenProgramCatalog, onOpenProgramSession]);

  if (!opaqueEntryAllowed) {
    return <div style={{ padding: 24 }}>Das abgesicherte Modul darf nur aus Bonni Core selbst geladen werden.</div>;
  }

  return (
    <iframe
      key={opaqueRpc ? rpcSessionId : entryUrl.href}
      ref={frameRef}
      src={entryUrl.href}
      title={moduleId}
      onLoad={opaqueRpc ? probeOpaqueFrame : () => sendContext({ force: true })}
      style={{ display: "block", width: "100%", minHeight: memberSection ? 0 : "100vh", border: 0 }}
      sandbox={opaqueRpc ? opaqueSandbox : "allow-scripts allow-same-origin allow-forms allow-downloads"}
      referrerPolicy={opaqueRpc ? "same-origin" : undefined}
    />
  );
}

export default function FeatureModuleHost({
  moduleId,
  token,
  fallbackRoute,
  onBack,
  onOpenControlCenter,
  onOpenMySettings,
  onOpenDashboard,
  onOpenMyDocuments,
  onOpenProgramCatalog,
  onOpenProgramSession,
  exportName,
  ...moduleProps
}) {
  const [state, setState] = useState({ loading: true, module: null, error: null });

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function loadManifest() {
      setState({ loading: true, module: null, error: null });

      try {
        const module = await fetchFeatureModule(token, moduleId);
        if (module && !cancelled) await verifyFeatureModuleEntry(module, { signal: controller.signal });
        if (!cancelled) {
          setState({ loading: false, module, error: null });
        }
      } catch (error) {
        if (!cancelled) {
          setState({ loading: false, module: null, error });
        }
      }
    }

    loadManifest();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [moduleId, token]);

  const entry = state.module ? featureModuleRuntimeEntry(state.module) : "";
  const integration = state.module ? featureModuleIntegration(state.module) : "module";
  const transport = state.module ? featureModuleTransport(state.module) : "";
  const rpcContract = state.module ? featureModuleRpcContract(state.module) : null;
  const sandboxCapabilities = state.module
    ? featureModuleSandboxCapabilities(state.module)
    : [];
  const isDockedApp = String(moduleId || "").startsWith("app.") || moduleId === "addon.docker";
  const LazyFeatureModule = useMemo(() => {
    if (!entry || integration === "iframe") return null;
    return createLazyComponent(entry, exportName || "default");
  }, [entry, exportName, integration]);

  if (state.loading) {
    return <div style={{ padding: 24 }}>Lade Fachmodul...</div>;
  }

  if (state.error) {
    return (
      <FeatureModuleUnavailable
        moduleId={moduleId}
        reason="load-failed"
        error={state.error}
        onBack={onBack}
        onOpenControlCenter={onOpenControlCenter}
      />
    );
  }

  if (!state.module) {
    return (
      <FeatureModuleUnavailable
        moduleId={moduleId}
        reason="not-found"
        onBack={onBack}
        onOpenControlCenter={onOpenControlCenter}
      />
    );
  }

  if (!isFeatureModuleActive(state.module)) {
    return (
      <FeatureModuleUnavailable
        module={state.module}
        moduleId={moduleId}
        reason="not-installed"
        onBack={onBack}
        onOpenControlCenter={onOpenControlCenter}
      />
    );
  }

  if (
    isDockedApp
    && (
      integration !== "iframe"
      || transport !== OPAQUE_RPC_TRANSPORT
      || !rpcContract
    )
  ) {
    return (
      <FeatureModuleUnavailable
        module={state.module}
        moduleId={moduleId}
        reason="incompatible-contract"
        onBack={onBack}
        onOpenControlCenter={onOpenControlCenter}
      />
    );
  }

  if (!LazyFeatureModule) {
    if (integration === "iframe" && entry) {
      return (
        <div className={onOpenDashboard ? "bonni-feature-desktop-host" : undefined}>
        {onOpenDashboard && <nav className="bonni-feature-desktop-nav" aria-label="Bonni Navigation">
          <button type="button" onClick={onOpenDashboard}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4M3 13h18" /></svg>
            Dashboard
          </button>
        </nav>}
        <FeatureModuleFrame
          entry={entry}
          moduleId={moduleId}
          token={token}
          user={moduleProps.user}
          shell={moduleProps.shell}
          branding={moduleProps.branding}
          activeWorkspace={moduleProps.activeWorkspace}
          allowedWorkspaces={moduleProps.allowedWorkspaces}
          onChangeWorkspace={moduleProps.onChangeWorkspace}
          onLogout={moduleProps.onLogout}
          onBack={onBack}
          onOpenControlCenter={onOpenControlCenter}
          onOpenMySettings={onOpenMySettings}
          onOpenDashboard={onOpenDashboard}
          onOpenMyDocuments={onOpenMyDocuments}
          onOpenMembers={moduleProps.onOpenMembers}
          onOpenProgramCatalog={onOpenProgramCatalog}
          onOpenProgramSession={moduleId === "addon.docker" ? onOpenProgramSession : undefined}
          memberSection={moduleProps.memberSection}
          transport={transport}
          rpcContract={rpcContract}
          sandboxCapabilities={sandboxCapabilities}
          moduleVersion={state.module?.version || state.module?.metadata?.version}
        />
        </div>
      );
    }

    return (
      <FeatureModuleUnavailable
        module={state.module}
        moduleId={moduleId}
        reason="missing-entry"
        onBack={onBack}
        onOpenControlCenter={onOpenControlCenter}
      />
    );
  }

  return (
    <FeatureModuleErrorBoundary
      resetKey={`${moduleId}:${entry}`}
      fallback={(error) => (
        <FeatureModuleUnavailable
          module={state.module}
          moduleId={moduleId}
          reason="load-failed"
          error={error}
          onBack={onBack}
          onOpenControlCenter={onOpenControlCenter}
          onOpenMySettings={onOpenMySettings}
          onOpenDashboard={onOpenDashboard}
        />
      )}
    >
      <Suspense fallback={<div style={{ padding: 24 }}>{featureModuleDisplayName(state.module)} wird geladen...</div>}>
        <LazyFeatureModule
          {...moduleProps}
          token={token}
          moduleManifest={state.module.manifest}
          featureModule={state.module}
          startRoute={fallbackRoute}
          onOpenControlCenter={onOpenControlCenter}
          onOpenMySettings={onOpenMySettings}
          onOpenDashboard={onOpenDashboard}
          onOpenMyDocuments={onOpenMyDocuments}
          onBackToMainMenu={onBack}
        />
      </Suspense>
    </FeatureModuleErrorBoundary>
  );
}
