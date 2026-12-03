const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const root = path.resolve(__dirname, "../..");
const sha = "a".repeat(40), head = "b".repeat(40);
function publish(t, scenario = "existing-tag") {
  const internal = path.resolve(root, "../internal"); fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, "publish-command-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  for (const name of ["scripts", "bin", "dist"]) fs.mkdirSync(path.join(work, name));
  fs.copyFileSync(path.join(root, "scripts/release.sh"), path.join(work, "scripts/release.sh"));
  fs.writeFileSync(path.join(work, "package.json"), JSON.stringify({ version: "8.4.2", build: { files: ["main.js"] } }));
  const assets = ["app.AppImage", "app.deb", "app.flatpak"].flatMap(name => [name, name + ".sha256"]);
  for (const name of assets) if (scenario !== "missing-file" || name !== assets[0]) fs.writeFileSync(path.join(work, "dist", name), "verified bytes");
  const manifest = { repository: "owner/repo", commit: scenario === "new-tag" ? head : sha, tag: "v8.4.2", notes: "Tagged changelog", assets: assets.map(name => ({ name })) };
  fs.writeFileSync(path.join(work, "state.json"), JSON.stringify({ scenario, manifest, calls: [] }));
  const tool = `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const file=process.env.STATE,state=JSON.parse(fs.readFileSync(file,'utf8'));
const tool=path.basename(process.argv[1]),args=process.argv.slice(2);
let input=null,result='';
if(tool==='build-exec'||args.includes('--json')&&args[0]==='workflow'||args.includes('--notes-file')) input=fs.readFileSync(0,'utf8');
state.calls.push({tool,args,input});
const fail=code=>{fs.writeFileSync(file,JSON.stringify(state));process.exit(code);};
if(tool==='build-exec') result=JSON.stringify(state.manifest);
else if(tool==='git') {
  if(args[0]==='status') result=state.scenario==='dirty'?' M main.js':'';
  else if(args[0]==='branch') result='main';
  else if(args[0]==='remote') result='https://github.com/owner/repo.git';
  else if(args[0]==='rev-parse') result=args[1]==='HEAD'?'${head}':'${sha}';
  else if(args[0]==='ls-remote') result=['new-tag','local-tag'].includes(state.scenario)?'':'${sha}\\trefs/tags/v8.4.2';
  else if(args[0]==='tag'&&args[1]==='--list') result=state.scenario==='local-tag'?'v8.4.2':'';
  else if(args[0]==='diff') {if(state.scenario==='changed-inputs') fail(4);}
  else if(args[0]==='show') result='Tagged changelog';
  else if(!['push','tag'].includes(args[0])) fail(98);
} else if(tool==='gh') {
  if(args[0]==='auth') result='(keyring)';
  else if(args[0]==='repo') result=JSON.stringify(args.includes('nameWithOwner')?{nameWithOwner:'owner/repo'}:{defaultBranchRef:{name:'main'}});
  else if(args[0]==='api') result=JSON.stringify(args.includes('--slurp')?[[{tag_name:'v8.4.1',published_at:'2024-01-01',draft:false,prerelease:false}]]:{sha:'${sha}'});
  else if(args[0]==='workflow') result='';
  else if(args[0]==='run'&&args[1]==='list') result=JSON.stringify([{databaseId:42,createdAt:new Date().toISOString().replace(/\\.\\d{3}Z$/,'Z')}]);
  else if(args[0]==='run'&&args[1]==='watch') {if(state.scenario==='workflow-failure') fail(19);}
  else if(args[0]==='run'&&args.includes('--log-failed')) result='Known publication failure';
  else if(args[0]==='release'&&args[1]==='create') result='draft';
  else if(args[0]==='release'&&args[1]==='view') result='https://github.com/owner/repo/releases/tag/v8.4.2';
  else fail(98);
} else fail(99);
fs.writeFileSync(file,JSON.stringify(state));process.stdout.write(result);
`;
  for (const name of ["gh", "git", "build-exec"]) fs.writeFileSync(path.join(work, "bin", name), tool, { mode: 0o755 });
  const result = spawnSync("bash", [path.join(work, "scripts/release.sh")], { encoding: "utf8", timeout: 10000,
    env: { ...process.env, PATH: path.join(work, "bin") + path.delimiter + process.env.PATH,
      BUILD_EXEC: path.join(work, "bin/build-exec") + " bash -c", GH_TOKEN: "", GITHUB_TOKEN: "", STATE: path.join(work, "state.json") } });
  assert.ifError(result.error);
  return { ...result, state: JSON.parse(fs.readFileSync(path.join(work, "state.json"), "utf8")) };
}

for (const scenario of ["existing-tag", "new-tag", "local-tag"]) test(`publication reuses existing files without tests/builds or tag moves (${scenario})`, t => {
  const result = publish(t, scenario);
  assert.equal(result.status, 0, result.stderr);
  const calls = result.state.calls;
  const metadata = calls.find(call => call.tool === "build-exec");
  assert(metadata.args[2].endsWith("exec node scripts/release-metadata.cjs"));
  assert.equal(JSON.parse(metadata.input).commit, scenario === "new-tag" ? head : sha);
  const upload = calls.find(call => call.tool === "gh" && call.args[0] === "release" && call.args[1] === "create");
  assert(upload.args.includes("--draft") && upload.args.includes("--verify-tag"));
  assert.equal(upload.args.filter(arg => arg.includes("/dist/")).length, 6);
  const dispatch = calls.filter(call => call.tool === "gh" && call.args[0] === "workflow");
  assert.equal(dispatch.length, 1);
  assert.equal(JSON.parse(dispatch[0].input).commit, scenario === "new-tag" ? head : sha);
  assert.equal(calls.filter(call => call.tool === "git" && call.args[0] === "tag" && call.args[1] !== "--list").length, scenario === "new-tag" ? 1 : 0);
  if (scenario !== "new-tag") assert(calls.find(call => call.tool === "git" && call.args[0] === "diff").args.includes("build"));
  assert(!calls.some(call => call.args.includes("rerun") || call.args.includes("--force")));
});

for (const scenario of ["dirty", "changed-inputs", "missing-file"]) test(`publication refuses unsafe inputs before uploads (${scenario})`, t => {
  const result = publish(t, scenario);
  assert.notEqual(result.status, 0);
  assert(!result.state.calls.some(call => call.tool === "gh" && ["release", "workflow"].includes(call.args[0])));
});

test("publication failure is reported without rerunning tests, builds or the workflow", t => {
  const result = publish(t, "workflow-failure");
  assert.notEqual(result.status, 0);
  assert.equal(result.state.calls.filter(call => call.tool === "gh" && call.args[0] === "workflow").length, 1);
  assert(result.state.calls.some(call => call.args.includes("--log-failed")));
  assert(!result.state.calls.some(call => call.args.includes("rerun")));
});
