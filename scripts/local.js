// One command for a full practice setup on your own computer:  npm run local
//   1. starts a private Hardhat blockchain on 127.0.0.1:8545
//   2. deploys CredChain, accredits an issuer and issues the sample certificate
//   3. serves the site on http://localhost:5173 and opens it
// Everything disappears when you press Ctrl+C.
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const WEB = path.join(ROOT, "web");
const RPC = "http://127.0.0.1:8545";
const PORT = Number(process.env.PORT) || 5173;
const EXPECTED = "0x5FbDB2315678afecb367f032d93F642f64180aa3"; // same constant as web/config.js
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".pdf": "application/pdf", ".woff2": "font/woff2",
};

const chainUp = () =>
  fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' })
    .then((r) => r.ok, () => false);

async function startChain() {
  if (await chainUp()) throw new Error("Something is already running on port 8545. Close the other local chain first.");
  const cli = require.resolve("hardhat/internal/cli/bootstrap");
  const child = spawn(process.execPath, [cli, "node", "--hostname", "127.0.0.1"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
  process.on("exit", () => child.kill());
  child.on("exit", (code) => { console.error(`The local chain stopped (code ${code}).`); process.exit(1); });
  for (let i = 0; i < 120; i++) {
    if (await chainUp()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("The local chain did not start within a minute.");
}

async function deployAndSeed() {
  process.env.HARDHAT_NETWORK = "localhost";
  const hre = require("hardhat");
  await hre.run("compile", { quiet: true });
  const [admin, issuer, student] = await hre.ethers.getSigners();
  const c = await hre.ethers.deployContract("CredChain", [admin.address]);
  await c.waitForDeployment();
  if ((await c.getAddress()) !== EXPECTED) throw new Error("Unexpected contract address: restart with a fresh local chain.");
  await (await c.addIssuer(issuer.address, "Faculty of Engineering (demo)")).wait();
  const hash = hre.ethers.keccak256(fs.readFileSync(path.join(WEB, "sample-certificate.pdf")));
  await (await c.connect(issuer).issue(student.address, hash, 0, "")).wait();
}

// Every address the site has, listed once at start-up. A request is only ever looked up here,
// so it can never reach a file outside the web folder.
function listPages() {
  const pages = new Map();
  for (const entry of fs.readdirSync(WEB, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const address = "/" + path.relative(WEB, file).split(path.sep).join("/");
    pages.set(address, file);
    if (entry.name === "index.html") pages.set(address.slice(0, -"index.html".length), file);
  }
  return pages;
}

function serve() {
  const pages = listPages();
  const server = http.createServer((req, res) => {
    const address = req.url.split("?")[0];
    if (address === "/staff") { res.writeHead(302, { Location: "/staff/" }).end(); return; }
    const file = pages.get(address);
    if (!file) { res.writeHead(404).end("Not found"); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.on("error", (e) => reject(e.code === "EADDRINUSE" ? new Error(`Port ${PORT} is busy. Close the other CredChain window first.`) : e));
    server.listen(PORT, "127.0.0.1", resolve);
  });
}

function openBrowser(url) {
  if (process.env.NO_OPEN) return;
  const [cmd, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] :
    process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {});
}

async function main() {
  console.log("Starting a private test blockchain...");
  await startChain();
  console.log("Deploying CredChain and issuing the sample certificate...");
  await deployAndSeed();
  await serve();
  const url = `http://localhost:${PORT}/?chain=local`;
  console.log(`\n  CredChain is ready:  ${url}\n  Staff portal:        http://localhost:${PORT}/staff/?chain=local\n
  Use the purple bar at the top of the page to act as admin, issuer or student.
  No MetaMask needed. Press Ctrl+C to stop.\n`);
  openBrowser(url);
}

process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
main().catch((e) => { console.error(`\n${e.message}`); process.exit(1); });
