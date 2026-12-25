// Opens a running copy of the site in a real browser and checks that it works.
//   node scripts/smoke-test.js http://localhost:5173 sepolia     (reads the real contract)
//   node scripts/smoke-test.js https://rameztheodory.github.io/CredChain sepolia
//   node scripts/smoke-test.js http://localhost:5173 local       (after "npm run local")
// Needs Chrome or Edge, and: npm install --no-save puppeteer-core
const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer-core");

const [address = "http://localhost:5173", chain = "sepolia"] = process.argv.slice(2);
const base = address.replace(/\/$/, "");
const BROWSERS = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
// The first credential ever issued on Sepolia. It was revoked, so its answer can never change.
const REVOKED = "0x9f065eb1e4bb03ac347f8e93fa5417bb44c876a35a0b6d476117d84a4c843ccb";

async function main() {
  const browser = await puppeteer.launch({ executablePath: BROWSERS.find((b) => b && fs.existsSync(b)), args: ["--no-sandbox"] });
  const page = await browser.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) problems.push(m.text()); });

  const warnings = new Set();
  page.on("console", (m) => { if (["warn", "warning", "error"].includes(m.type())) warnings.add(m.text()); });

  let failed = 0;
  const check = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };
  const shows = (selector, text) =>
    page.waitForFunction((s, t) => document.querySelector(s)?.innerText.includes(t), { timeout: 45000 }, selector, text).then(() => true, () => false);

  if (chain === "local") {
    await page.goto(`${base}/?chain=local`);
    check("connects to the local contract", await shows("#contractBadge", "Local contract"));
    const file = await page.$("#verifyFile");
    await file.uploadFile(path.join(__dirname, "..", "web", "sample-certificate.pdf"));
    check("the sample certificate is valid", await shows("#verifyResult", "Valid credential"));
  } else {
    await page.goto(`${base}/?chain=sepolia&hash=${REVOKED}`);
    check("finds the verified contract on Sepolia", await shows("#contractBadge", "Verified contract"));
    check("reads a revoked credential from Sepolia", await shows("#verifyResult", "Revoked"));
  }
  await page.click("[data-tab=activity]");
  check("the activity page lists past events", await shows("#feed", "issued to"));
  check("fonts load", await page.evaluate(() => document.fonts.ready.then(() => [...document.fonts].some((f) => f.status === "loaded"))));
  await page.goto(`${base}/staff/?chain=${chain}`);
  check("the staff portal reads the contract history", await page.waitForFunction(() => Number(document.querySelector("#kpiIssued")?.innerText) > 0, { timeout: 30000 }).then(() => true, () => false));
  const links = await page.$$eval("#regTable a, #publicLink", (all) => all.map((a) => a.href).filter((h) => !h.includes("etherscan.io")));
  check("verify links point to this site", links.length > 1 && links.every((h) => h.toLowerCase().startsWith(`${base}/`.toLowerCase())));
  check("no page errors", problems.length === 0);
  problems.forEach((p) => console.log("     ", p));
  if (failed) warnings.forEach((w) => console.log("  console:", w));
  await browser.close();
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exit(1); });
