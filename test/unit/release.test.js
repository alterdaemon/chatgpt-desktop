const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const root = path.resolve(__dirname, "../.."), sha = "a".repeat(40);
function release(t, scenario = "new-tag") {
  const internal = path.resolve(root, "../internal"); fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, "release-command-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  for (const name of ["scripts", "bin"]) fs.mkdirSync(path.join(work, name));
  fs.copyFileSync(path.join(root, "scripts/release.sh"), path.join(work, "scripts/release.sh"));
  fs.writeFileSync(path.join(work, "package.json"), JSON.stringify({ version: "8.4.2" }));
  fs.writeFileSync(path.join(work, "state.json"), JSON.stringify({ scenario, calls: [] }));
  const tool = `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const file=process.env.STATE,state=JSON.parse(fs.readFileSync(file,'utf8'));
const tool=path.basename(process.argv[1]),args=process.argv.slice(2);
state.calls.push({tool,args});
let result='';
const fail=code=>{fs.writeFileSync(file,JSON.stringify(state));process.exit(code);};
if(tool==='git') {
  if(args[0]==='status') result=state.scenario==='dirty'?' M main.js':'';
  else if(args[0]==='branch') result='main';
  else if(args[0]==='remote') result='https://github.com/owner/repo.git';
  else if(args[0]==='rev-parse') result=state.scenario==='changed-local-tag'&&args[1]!=='HEAD'?'b'.repeat(40):'${sha}';
  else if(args[0]==='ls-remote') result=state.scenario==='existing-remote-tag'?'${sha}\\trefs/tags/v8.4.2':'';
  else if(args[0]==='tag'&&args[1]==='--list') result=['local-tag','changed-local-tag'].includes(state.scenario)?'v8.4.2':'';
  else if(!['push','tag'].includes(args[0])) fail(98);
} else if(tool==='gh') {
  if(args[0]==='auth') result='(keyring)';
  else if(args[0]==='repo') result=JSON.stringify(args.includes('nameWithOwner')?{nameWithOwner:'owner/repo'}:{defaultBranchRef:{name:'main'}});
  else if(args[0]==='api') result=JSON.stringify({runners:state.scenario==='missing-runners'?[]:[1,2].map(id=>({id,status:'online',busy:false,labels:[{name:'specshell-release'}]}))});
  else if(args[0]==='run'&&args[1]==='list') result=JSON.stringify([{databaseId:42}]);
  else if(args[0]==='run'&&args[1]==='watch') {if(state.scenario==='workflow-failure') fail(19);}
  else if(args[0]==='run'&&args.includes('--log-failed')) result='Known failure';
  else if(args[0]==='release'&&args[1]==='view') result='https://github.com/owner/repo/releases/tag/v8.4.2';
  else fail(98);
} else fail(99);
fs.writeFileSync(file,JSON.stringify(state));process.stdout.write(result);
`;
  for (const name of ["gh", "git"]) fs.writeFileSync(path.join(work, "bin", name), tool, { mode: 0o755 });
  const result = spawnSync("bash", [path.join(work, "scripts/release.sh")], { encoding: "utf8", timeout: 10000,
    env: { ...process.env, PATH: path.join(work, "bin") + path.delimiter + process.env.PATH,
      GH_TOKEN: "", GITHUB_TOKEN: "", STATE: path.join(work, "state.json") } });
  assert.ifError(result.error);
  return { ...result, state: JSON.parse(fs.readFileSync(path.join(work, "state.json"), "utf8")) };
}

for (const scenario of ["new-tag", "local-tag"]) test(`one tag push starts the complete Actions workflow without local tests/builds (${scenario})`, t => {
  const result = release(t, scenario);
  assert.equal(result.status, 0, result.stderr);
  const calls = result.state.calls;
  assert.deepEqual(calls.filter(call => call.tool === "git" && call.args[0] === "push").map(call => call.args), [
    ["push", "origin", "main"], ["push", "origin", "refs/tags/v8.4.2"],
  ]);
  const lookup = calls.find(call => call.tool === "gh" && call.args[0] === "run" && call.args[1] === "list").args;
  assert.equal(lookup[lookup.indexOf("--branch") + 1], "v8.4.2");
  assert.equal(lookup[lookup.indexOf("--event") + 1], "push");
  assert.equal(calls.filter(call => call.tool === "git" && call.args[0] === "tag" && call.args[1] !== "--list").length, scenario === "new-tag" ? 1 : 0);
  assert(!calls.some(call => call.args.includes("workflow") || call.args.includes("rerun") || call.args.includes("--force")));
});

for (const scenario of ["dirty", "existing-remote-tag", "changed-local-tag", "missing-runners"]) test(`unsafe release input stops before any push (${scenario})`, t => {
  const result = release(t, scenario);
  assert.notEqual(result.status, 0);
  assert(!result.state.calls.some(call => call.tool === "git" && call.args[0] === "push"));
});

test("a failed workflow preserves evidence without an automatic retry or a main-branch substitute", t => {
  const result = release(t, "workflow-failure");
  assert.notEqual(result.status, 0);
  assert(result.state.calls.some(call => call.args.includes("--log-failed")));
  assert.equal(result.state.calls.filter(call => call.tool === "git" && call.args.includes("refs/tags/v8.4.2") && call.args[0] === "push").length, 1);
  assert(!result.state.calls.some(call => call.args.includes("rerun") || call.args[0] === "workflow"));
});
