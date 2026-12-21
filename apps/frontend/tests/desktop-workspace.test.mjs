import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Window } from "happy-dom";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const mocks = {
  "MemberFileStoragePage.jsx": `import {createElement as h} from 'react';export default function Storage(p){globalThis.__workspaceStorage=p;return h('div',{'data-storage':true},h('button',{onClick:p.onOpenFolderOptions},'Open folder options'),h('button',{onClick:()=>p.onOpenNewWindow({documents:true})},'Open another folder'));}`,
  "MemberStoragePreviewPage.jsx": "export default function Storage(){return null;}",
  "MemberDesktopGrid.jsx": `import {createElement as h} from 'react';export default function Grid(p){return h('div',null,p.items.map(i=>h('div',{key:i.id},i.content)));}`,
  "desktopProgramsApi.js": `export async function fetchDesktopPrograms(){return [];}export async function startDesktopProgram(){throw new Error('No fake program installed');}export async function openDesktopArchiveTools(){throw new Error('No fake archive tool installed');}`,
  "DesktopStorePanel.jsx": `import {createElement as h} from 'react';export default function Store(p){globalThis.__workspaceStore=p;return h('p',null,'Actual Store boundary');}`,
};

async function desktop(work) {
  const window = new Window({ url: "https://bonni.example/dashboard", settings: { disableIframePageLoading: true } });
  const names = ["window", "document", "navigator", "HTMLElement", "Node", "Event", "IS_REACT_ACT_ENVIRONMENT", "__workspaceStorage", "__workspaceStore"];
  const saved = new Map(names.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names.slice(0, 6)) Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react"), { act } = React, { createRoot } = await import("react-dom/client");
  const temp = await mkdtemp(path.join(root, "node_modules/.desktop-workspace-"));
  const output = path.join(temp, "workspace.mjs");
  await build({ entryPoints: [path.join(root, "src/system/desktop/pages/MemberDesktopPage.jsx")], outfile: output,
    bundle: true, format: "esm", platform: "node", jsx: "automatic", external: ["react", "react-dom"], loader: { ".css": "empty" },
    plugins: [{ name: "workspace-boundaries", setup(plugin) {
      plugin.onResolve({ filter: /.*/ }, args => {
        const key = Object.keys(mocks).find(name => args.path.endsWith(name));
        return key ? { path: key, namespace: "fixture" } : undefined;
      });
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: mocks[args.path], loader: "js" }));
    } }],
  });
  const Desktop = (await import(pathToFileURL(output).href)).default;
  const host = document.createElement("div"); document.body.append(host); const mount = createRoot(host);
  const box = (x, y, width, height) => ({ x, y, left:x, top:y, width, height, right:x+width, bottom:y+height, toJSON() {} });
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("member-desktop-workspace")) return box(0, 0, 1024, 720);
    if (this.classList.contains("member-desktop-taskbar")) return box(0, 720, 1024, 36);
    if (this.classList.contains("member-desktop-window")) return this.classList.contains("is-maximized")
      ? box(0,0,1024,720) : box(parseFloat(this.style.left),parseFloat(this.style.top),parseFloat(this.style.width),parseFloat(this.style.height));
    return box(0,0,100,30);
  };
  const defaults = { ownerKey: "member-a:club-a", user: { accountId:"member-a" }, shell:{} };
  const render = props => act(async () => { mount.render(React.createElement(Desktop, { ...defaults, ...props })); await Promise.resolve(); });
  const click = element => act(async () => { assert.ok(element, "click target exists"); element.click(); await Promise.resolve(); });
  const button = (text, parent=host) => [...parent.querySelectorAll("button")].find(node => node.textContent.trim() === text);
  const dispatch = (element, type, init={}) => act(async () => { element.dispatchEvent(new window[type.startsWith("pointer") ? "PointerEvent" : type.startsWith("key") ? "KeyboardEvent" : "MouseEvent"](type, { bubbles:true, cancelable:true, isPrimary:true, ...init })); await Promise.resolve(); });
  const start = () => click(host.querySelector(".member-desktop-start"));
  const frame = type => host.querySelector(`[data-window-id="${type}"]`);
  try { return await work({ window, host, act, render, click, button, dispatch, start, frame }); }
  finally {
    await act(() => mount.unmount()); await window.happyDOM.cancelAsync(); await window.happyDOM.close();
    await rm(temp, {recursive:true,force:true});
    for (const key of names) { const descriptor=saved.get(key); if(descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key]; }
  }
}

test("Start opens separate settings and Store windows, lists real registered programs and logs out directly", async () => desktop(async ({host,render,click,button,start,frame}) => {
  let logout=0, profile=0, opened=0;
  const shell={onLogout:()=>logout++,onOpenProfile:()=>profile++,desktopApplications:[{id:"app.real",title:"StüberlApp",onOpen:()=>opened++}]};
  await render({shell}); await start();
  const menu=host.querySelector('[aria-label="Startmenü"]');
  assert.deepEqual([...menu.querySelectorAll("button")].map(n=>n.textContent.trim()),["Programme›","Einstellungen","Store","Abmelden"]);
  assert.equal(host.textContent.includes("Thunderbird"),false);
  await click(button("Programme›",menu)); await click(button("StüberlApp")); assert.equal(opened,1);
  await start(); await click(button("Einstellungen"));
  assert.ok(frame("settings")); assert.equal(host.querySelector('[aria-label="Startmenü"]'),null);
  assert.deepEqual([...frame("settings").querySelectorAll(".desktop-settings-hub button")].map(n=>n.textContent.trim()),["Profil","Darstellung","Sprachoption","Verbindungen"]);
  await click(button("Profil",frame("settings"))); assert.equal(profile,1);
  await click(button("Verbindungen",frame("settings"))); assert.equal(globalThis.__workspaceStorage.initialLocation.openConnections,true);
  await start(); await click(button("Store")); assert.ok(frame("store"));
  assert.equal(globalThis.__workspaceStore.onOpenProgram,undefined,"missing viewer permission remains unavailable to Store");
  await start(); await click(button("Abmelden")); assert.equal(logout,1);
}));

test("multiple windows move, resize on eight sides, activate, maximize, minimize and restore without losing geometry", async () => desktop(async ({host,render,click,button,dispatch,frame}) => {
  await render(); await click(host.querySelector('[aria-label="Arbeitsplatz öffnen"]'));
  await click(button("Open another folder"));
  const first=frame("computer-1"), second=frame("computer-2");
  assert.ok(first&&second); assert.equal(first.querySelectorAll("[data-resize-direction]").length,8);
  assert.equal(second.classList.contains("is-active"),true);
  await dispatch(first,"pointerdown",{pointerId:1,button:0});
  assert.equal(first.classList.contains("is-active"),true); assert.ok(Number(first.style.zIndex)>Number(second.style.zIndex));
  const width=parseFloat(first.style.width), left=parseFloat(first.style.left), top=parseFloat(first.style.top);
  await dispatch(first.querySelector('[data-resize-direction="e"]'),"keydown",{key:"ArrowRight"});
  assert.equal(parseFloat(first.style.width),width+8);
  await dispatch(first.querySelector("header"),"pointerdown",{pointerId:2,button:0,clientX:left+40,clientY:top+20});
  await dispatch(first,"pointermove",{pointerId:2,clientX:left+70,clientY:top+60});
  await dispatch(first,"pointerup",{pointerId:2});
  assert.equal(parseFloat(first.style.left),left+30); assert.equal(parseFloat(first.style.top),top+40);
  const rectangle=[first.style.left,first.style.top,first.style.width,first.style.height];
  await dispatch(first.querySelector("header"),"dblclick",{detail:2}); assert.equal(first.classList.contains("is-maximized"),true);
  assert.equal(first.querySelectorAll("[data-resize-direction]").length,0);
  await click(first.querySelector('[aria-label="Arbeitsplatz wiederherstellen"]'));
  assert.deepEqual([first.style.left,first.style.top,first.style.width,first.style.height],rectangle);
  await click(first.querySelector('[aria-label="Arbeitsplatz minimieren"]')); assert.equal(first.hidden,true);
  await click(host.querySelector('[data-window-task="computer-1"]')); assert.equal(first.hidden,false);
  assert.deepEqual([first.style.left,first.style.top,first.style.width,first.style.height],rectangle);
  await click(first.querySelector('[aria-label="Arbeitsplatz schließen"]')); assert.equal(frame("computer-1"),null);
  assert.equal(host.querySelector('[data-window-task="computer-1"]'),null); assert.equal(second.classList.contains("is-active"),true);
}));

test("folder options preserve the three icons, discard closed drafts, apply click mode globally and persist per member", async () => desktop(async ({window,host,render,click,button,dispatch,frame}) => {
  await render();
  const shortcut=host.querySelector('[aria-label="Arbeitsplatz öffnen"]');
  await dispatch(shortcut,"click",{detail:1}); assert.equal(frame("computer-1"),null,"single click selects by default");
  await dispatch(shortcut,"dblclick",{detail:2}); assert.ok(frame("computer-1"));
  await click(button("Open folder options"));
  assert.equal(frame("folder-options").querySelectorAll(".desktop-preferences-group__icon").length,3);
  assert.deepEqual([...frame("folder-options").querySelectorAll('[role="tab"]')].map(n=>n.textContent),["Allgemein","Ansicht"]);
  await click(frame("folder-options").querySelector('input[value="single"]'));
  await click(frame("folder-options").querySelector('[aria-label="Ordneroptionen schließen"]'));
  await click(button("Open folder options"));
  assert.equal(frame("folder-options").querySelector('input[value="double"]').checked,true,"window close discards unapplied drafts");
  await click(frame("folder-options").querySelector('input[value="single"]'));
  await click(button("OK",frame("folder-options"))); assert.equal(frame("folder-options"),null);
  assert.equal(globalThis.__workspaceStorage.desktopPreferences.openMode,"single");
  await dispatch(shortcut,"click",{detail:1}); assert.ok(frame("computer-2"));
  await render({ownerKey:"member-b:club-a"}); assert.equal(frame("computer-1"),null);
  await render(); await click(host.querySelector('[aria-label="Arbeitsplatz öffnen"]'));
  assert.equal(globalThis.__workspaceStorage.desktopPreferences.openMode,"single");
  assert.ok(window.localStorage.length>0);
}));

test("taskbar context menu opens real appearance preferences and applies compact height and task labels", async () => desktop(async ({host,render,click,button,dispatch,frame}) => {
  await render(); await click(host.querySelector('[aria-label="Arbeitsplatz öffnen"]'));
  await dispatch(host.querySelector('[aria-label="Startleiste"]'),"contextmenu",{clientX:40});
  await click(button("Startleiste anpassen …"));
  const display=frame("display"); assert.ok(display);
  const select=display.querySelector("select"); select.value="32";
  await dispatch(select,"change"); await click(display.querySelector('input[type="checkbox"]'));
  await click(button("Übernehmen",display));
  assert.equal(host.querySelector(".member-desktop-page").style.getPropertyValue("--member-taskbar-height"),"32px");
  assert.equal(host.querySelector(".member-desktop-page").classList.contains("member-desktop-page--icon-tasks"),true);
  assert.ok(host.querySelector('[data-window-task="computer-1"]'));
}));

test("the program host attaches to the actual desktop and releases its DOM slots before owner teardown", async () => desktop(async ({host,render}) => {
  const calls=[];
  const programWindowsHost={attachDesktop(workspace,tasks){
    calls.push(["attach",workspace.isConnected,tasks.isConnected,workspace.className,tasks.className]);
    return ()=>calls.push(["cleanup",workspace.isConnected,tasks.isConnected]);
  }};
  await render({shell:{programWindowsHost}});
  assert.deepEqual(calls[0],["attach",true,true,"member-desktop-workspace","member-desktop-program-tasks"]);
  await render({ownerKey:"member-b:club-a"});
  assert.deepEqual(calls[1],["cleanup",true,true],"layout cleanup runs before React removes the workspace");
  assert.equal(host.querySelectorAll(".member-desktop-program-tasks").length,1);
}));

test("document archive entry opens exactly one real archive window and leaves personal documents accessible", async () => desktop(async ({host, render}) => {
  await render({ initialOpen: "document-archive" });
  assert.deepEqual(globalThis.__workspaceStorage.initialLocation, { documentArchive: true });
  assert.equal(host.querySelectorAll("[data-storage]").length, 1);
  await render({ initialOpen: "document-archive" });
  assert.equal(host.querySelectorAll("[data-storage]").length, 1);
  await render({ initialOpen: "documents" });
  assert.equal(host.querySelectorAll("[data-storage]").length, 2);
  assert.equal(globalThis.__workspaceStorage.initialLocation.documents, true);
}));
