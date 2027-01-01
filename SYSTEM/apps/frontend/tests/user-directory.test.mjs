import test from "node:test";
import assert from "node:assert/strict";
import { filterDirectory, filterChoices, compareRoles, detailGroups, groupRoles, directoryPage, isTechnical, searchText } from "../src/platform/control-center/benutzer/directoryModel.ts";

const rows = [
  {login: "Küche 10", technical: true}, {login: "Andrea", technical: false},
  {login: "Küche 2", technical: true}, {login: "koch", technical: false},
];

test("technicalOnly takes precedence and mixed usage is personal by default", () => {
  const technical = "Technischer Account";
  assert.equal(isTechnical(true, ["Lokal"]), true);
  assert.equal(isTechnical(false, [technical]), false);
  assert.equal(isTechnical(undefined, [technical]), true);
  assert.equal(isTechnical(undefined, [technical, "Lokal"]), false);
  assert.equal(isTechnical(undefined, []), false);
});

test("type counts and the list use the same classification, independent of login", () => {
  const people = directoryPage(rows, "people", 0, 10, null);
  assert.deepEqual(people.counts, {all:4, people:2, technical:2});
  assert.deepEqual(people.items, [rows[1],rows[3]]);
  assert.deepEqual(directoryPage(rows, "technical", 0, 10, null).items, [rows[0],rows[2]]);
});

test("German numeric sorting leaves the incoming list unchanged", () => {
  const snapshot = structuredClone(rows);
  assert.deepEqual(directoryPage(rows,"technical",0,10,"asc").items, [rows[2],rows[0]]);
  assert.deepEqual(directoryPage(rows,"technical",0,10,"desc").items, [rows[0],rows[2]]);
  assert.deepEqual(rows,snapshot);
});

test("refreshing and filtering clamp page boundaries", () => {
  const many = Array.from({length:21},(_,i)=>({login:String(i),technical:i%2===0}));
  const last = directoryPage(many,"all",4,10,null);
  assert.equal(last.current,2);
  assert.deepEqual(last.items,[many[20]]);
  assert.equal(directoryPage(many,"people",2,10,null).current,0);
  assert.equal(directoryPage(many,"all",-1,10,null).start,0);
  assert.equal(directoryPage([],"all",2,10,null).total,0);
});

test("umlauts and transliterated typing match", () => {
  assert.equal(searchText(" StüberlApp "),searchText("STUEBERLAPP"));
  assert.equal(searchText("Großküche"),searchText("Grosskueche"));
});

test("selected account is identified by its persistent key even when refreshed or reordered", () => {
  const values = rows.map((row,key)=>({...row,key:String(key)}));
  const result = detailGroups(values.toReversed(),"all","2");
  assert.equal(result.selected.login,"Küche 2");
  assert.deepEqual(result.people.map(r=>r.login),["koch","Andrea"]);
  assert.deepEqual(result.technical.map(r=>r.login),["Küche 2","Küche 10"]);
});
test("hidden or removed selection never shows a stale member in the detail view", () => {
  const values = rows.map((row,key)=>({...row,key:String(key)}));
  assert.equal(detailGroups(values,"people","0").selected.login,"Andrea");
  assert.equal(detailGroups(values,"technical","gone").selected.login,"Küche 10");
  assert.equal(detailGroups([],"all","1").selected,undefined);
});
test("groups app roles by module without discarding managed labels",()=>{
  assert.deepEqual(groupRoles(["Administrator","App: KontorApp · Manager","KontorApp · Leser","KontorApp · Leser","StüberlApp · Tisch (verwaltet)"]),[
    {name:"Control Center",roles:["Administrator"]},{name:"KontorApp",roles:["Manager","Leser"]},
    {name:"StüberlApp",roles:["Tisch (verwaltet)"]},
  ]);
});
test("custom permissions and add-on prefixes stay visible without invented mappings",()=>{
  assert.deepEqual(groupRoles(["","Buchhaltung","Add-on: Hub · Export · Finanzen","App: Lager · Inventur"]),[
    {name:"Weitere Rollen",roles:["Buchhaltung"]},{name:"Add-on: Hub",roles:["Export · Finanzen"]},{name:"Lager",roles:["Inventur"]},
  ]);
  assert.deepEqual(groupRoles([]),[]);
});

const sample = [
  {searchIndex: searchText("manager Lena Berger"), status:"Aktiviert", roles:["App: HocketApp · Manager","StüberlApp · Mitglied"]},
  {searchIndex: searchText("koch Küche"), status:"Deaktiviert", roles:["StüberlApp · Küche (verwaltet)"]},
  {searchIndex: searchText("Martin Peters"), status:"Aktiviert", roles:["App: StüberlApp · Manager"]},
];
const empty = {status:"",role:"",area:"",search:""};
test("names, multi-word searches and login names are independent of role labels",()=>{
  assert.deepEqual(filterDirectory(sample,{...empty,search:"  berger   LeNA "}),[sample[0]]);
  assert.deepEqual(filterDirectory(sample,{...empty,search:"manager"}),[sample[0]]);
  assert.deepEqual(filterDirectory(sample,{...empty,search:"KUECHE"}),[sample[1]]);
  assert.deepEqual(filterDirectory(sample,{...empty,search:"    "}),sample);
});
test("role and area must belong to the same assignment",()=>{
  assert.deepEqual(filterDirectory(sample,{...empty,role:"Manager",area:"StüberlApp"}),[sample[2]]);
  assert.deepEqual(filterDirectory(sample,{...empty,role:"Manager",area:"HocketApp"}),[sample[0]]);
  assert.deepEqual(filterDirectory(sample,{...empty,role:"Manager",status:"Deaktiviert"}),[]);
  assert.deepEqual(filterDirectory(sample,{...empty,area:"StüberlApp",search:"ko",status:"Deaktiviert"}),[sample[1]]);
});
test("each area lists its real roles including managed assignments",()=>{
  assert.deepEqual(filterChoices(sample,"HocketApp").roles,["Manager"]);
  assert.deepEqual(filterChoices(sample,"StüberlApp").roles,["Küche (verwaltet)","Manager","Mitglied"]);
  assert.deepEqual(filterChoices([],""),{areas:[],roles:[]});
});
test("comparison does not equate identical roles in different apps",()=>{
  const results=compareRoles(sample[0].roles,[...sample[2].roles,"StüberlApp · Mitglied"]);
  assert.deepEqual(results.map(g=>[g.name,g.onlyA,g.onlyB]),[["HocketApp",["Manager"],[]],["StüberlApp",[],["Manager"]]]);
  assert.deepEqual(compareRoles([],[]),[]);
});
