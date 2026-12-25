// CredChain front end: plain JavaScript + ethers v6 (vendored, no build step).
import { ethers } from "./vendor/ethers.min.js";
import { CONTRACT_ADDRESS, DEPLOY_BLOCK, CHAIN_ID, CHAIN_ID_HEX, EXPLORER, READ_RPCS, ABI, LOCAL, NETWORK_NAME, wallet, FAUCET_URL, VERIFIED_LINKS, SOURCIFY_API } from "./config.js";
import { readEvents } from "./history.js";
import { Seal, stampSeal, stampAll } from "./seal.js";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const iface = new ethers.Interface(ABI);
const ISSUER_ROLE = ethers.id("ISSUER_ROLE");
const ADMIN_ROLE = ethers.ZeroHash; // DEFAULT_ADMIN_ROLE
const STATUS = ["NotFound", "Valid", "Revoked", "Expired"];
const REASONS = { 1: "Issued in error", 2: "Fraud", 3: "Withdrawn" };
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;

let readProvider = null;  // public RPC, works without a wallet
let readContract = null;
let browserProvider = null;
let signer = null;
let account = null;
let chainOk = false;
let lastScanned = DEPLOY_BLOCK - 1;
let txBusy = false; // one transaction at a time: blocks double-clicks
const issuers = new Set(); // every address ever seen in IssuerAdded/IssuerSuspended

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const addrLink = (a) => LOCAL ? `<span class="mono" title="${a}">${short(a)}</span>` : `<a href="${EXPLORER}/address/${a}" target="_blank" rel="noopener" class="mono">${short(a)}</a>`;
const txLink = (h) => LOCAL ? `<span class="mono" title="${h}">tx ${short(h)}</span>` : `<a href="${EXPLORER}/tx/${h}" target="_blank" rel="noopener">View on Etherscan</a>`;
const fmtDate = (ts) => (Number(ts) === 0 ? "Never" : new Date(Number(ts) * 1000).toLocaleString());

// ---------------------------------------------------------------------------
// Read-only provider (no wallet needed)
// ---------------------------------------------------------------------------
async function initReadProvider() {
  const network = ethers.Network.from(CHAIN_ID);
  for (const url of READ_RPCS) {
    try {
      const p = new ethers.JsonRpcProvider(url, network, { staticNetwork: network });
      await p.getBlockNumber();
      readProvider = p;
      readContract = new ethers.Contract(CONTRACT_ADDRESS, ABI, p);
      console.log("Read RPC:", url);
      return;
    } catch (e) {
      console.warn("RPC failed, trying next:", url, e.shortMessage || e.message);
    }
  }
  if (LOCAL) throw new Error("The local test chain is not running. Start it with: npm run local");
  // Last resort: read through the wallet if one is installed.
  if (wallet()) {
    readProvider = new ethers.BrowserProvider(wallet());
    readContract = new ethers.Contract(CONTRACT_ADDRESS, ABI, readProvider);
  } else {
    throw new Error("Could not reach any Sepolia RPC. Check your internet connection.");
  }
}

// Prove the site talks to the genuine, source-verified contract:
// 1) there is contract code at the address on Sepolia, 2) Sourcify reports an exact source match.
async function checkContract() {
  const b = $("contractBadge");
  if (!LOCAL) b.href = VERIFIED_LINKS.Etherscan;
  try {
    const code = await readProvider.getCode(CONTRACT_ADDRESS);
    if (!code || code === "0x") { b.className = "badge red"; b.textContent = "No contract at this address"; return; }
  } catch { b.className = "badge grey"; b.textContent = "Contract: can't check"; return; }
  if (LOCAL) { b.className = "badge green"; b.textContent = "Local contract"; return; }
  try {
    const r = await fetch(SOURCIFY_API);
    const j = r.ok ? await r.json() : {};
    if (j.match === "exact_match" || j.match === "match") {
      b.className = "badge green";
      b.textContent = "Verified contract";
      b.title = `Source code verified (Sourcify: ${j.match.replace("_", " ")}, ${j.verifiedAt?.slice(0, 10) || ""}). Also verified on Etherscan and Blockscout. Click to read the code.`;
    } else {
      b.className = "badge amber"; b.textContent = "Contract source not verified";
    }
  } catch {
    // Sourcify unreachable: still show the contract exists, and the static links.
    b.className = "badge green"; b.textContent = "Contract found"; b.title = "Click to read the verified source on Etherscan.";
  }
}

// ---------------------------------------------------------------------------
// Readable error messages
// ---------------------------------------------------------------------------
function decodeRevert(e) {
  if (e?.revert?.name) return e.revert;
  // Look for raw revert data anywhere in the nested error.
  const seen = new Set();
  const stack = [e];
  while (stack.length) {
    const x = stack.pop();
    if (!x || typeof x !== "object" || seen.has(x)) continue;
    seen.add(x);
    if (typeof x.data === "string" && x.data.startsWith("0x") && x.data.length >= 10) {
      try { const p = iface.parseError(x.data); if (p) return { name: p.name, args: p.args }; } catch {}
    }
    for (const k of ["error", "info", "data", "cause"]) stack.push(x[k]);
  }
  return null;
}

function friendlyError(e) {
  const code = e?.code ?? e?.info?.error?.code ?? e?.error?.code;
  if (code === "ACTION_REJECTED" || code === 4001) return "You rejected the request in your wallet.";
  if (code === "INSUFFICIENT_FUNDS") return "Not enough Sepolia ETH to pay for gas. Use the “get free test ETH” link at the top or bottom of the page.";
  const r = decodeRevert(e);
  if (r) {
    const a = r.args || [];
    switch (r.name) {
      case "AccessControlUnauthorizedAccount":
        return a[1] === ISSUER_ROLE ? "This wallet is not an accredited issuer (or it was suspended)." : "Only the admin wallet can do this.";
      case "EnforcedPause": return "The contract is paused by the admin. Try again after it is unpaused.";
      case "ExpectedPause": return "The contract is not paused.";
      case "Soulbound": return "Credentials are soulbound and cannot be transferred.";
      case "ZeroAddress": return "The address cannot be the zero address.";
      case "ZeroHash": return "The document hash cannot be zero.";
      case "DuplicateHash": return `This document was already issued (hash ${short(a[0])}). Each certificate can be issued only once.`;
      case "NotIssuerOf": return `You can only revoke credentials your own wallet issued (token #${a[0]}).`;
      case "AlreadyRevoked": return `Credential #${a[0]} is already revoked.`;
      case "LengthMismatch": return "The number of students and hashes must match.";
      case "InvalidExpiry": return "The expiry date must be in the future.";
      case "InvalidReason": return "Revocation reason must be 1, 2 or 3.";
      case "BatchTooLarge": return `Batch too large (${a[0]}). The maximum is 50 per transaction.`;
      case "ERC721NonexistentToken": return `No credential exists with token ID ${a[0]}.`;
      default: return `Contract rejected the transaction: ${r.name}`;
    }
  }
  if (code === "NETWORK_ERROR") return "Network error. Check your connection and that the wallet is on Sepolia.";
  return e?.shortMessage || e?.reason || e?.message || String(e);
}

// Write buttons are disabled when not connected, on the wrong network, or while a transaction is in flight.
function updateWriteButtons() {
  const reason = !signer ? "Connect your wallet first" : !chainOk ? "Switch to Sepolia first" : txBusy ? "Wait for the current transaction" : "";
  document.querySelectorAll(".btn.write").forEach((b) => { b.disabled = !!reason; b.title = reason; });
}

// ---------------------------------------------------------------------------
// Transaction toasts (pending / confirmed / failed)
// ---------------------------------------------------------------------------
function toast(state, title, body) {
  const el = document.createElement("div");
  el.className = `tx ${state}`;
  el.innerHTML = `<button class="x" title="Dismiss" aria-label="Dismiss">×</button><strong></strong><div class="body"></div>`;
  const close = () => { el.classList.add("leaving"); setTimeout(() => el.remove(), 220); };
  el.querySelector(".x").onclick = close;
  $("txLog").prepend(el);
  const set = (s, t, b) => {
    el.className = `tx ${s}`;
    el.querySelector("strong").textContent = t;
    el.querySelector(".body").innerHTML = b || "";
    if (s === "confirmed" || s === "info") setTimeout(close, 15000);
  };
  set(state, title, body);
  return set;
}

async function runTx(label, method, args, onDone) {
  if (!signer) return toast("failed", label, "Connect your wallet first.");
  if (!chainOk) return toast("failed", label, "Your wallet is on the wrong network. Click “Switch to Sepolia”.");
  if (txBusy) return toast("failed", label, "Another transaction is still in progress.");
  txBusy = true; updateWriteButtons();
  const c = new ethers.Contract(CONTRACT_ADDRESS, ABI, signer);
  const set = toast("pending", `${label}…`, "Checking the transaction…");
  try {
    await c[method].staticCall(...args); // dry run: catches reverts with a readable reason, no gas spent
    set("pending", `${label}…`, "Confirm in your wallet.");
    const tx = await c[method](...args);
    set("pending", `${label}: pending`, `Waiting for confirmation. ${txLink(tx.hash)}`);
    const rc = await tx.wait();
    if (rc.status === 1) {
      set("confirmed", `${label}: confirmed`, `Block ${rc.blockNumber}, gas used ${rc.gasUsed}. ${txLink(tx.hash)}`);
      onDone?.(rc);
      void refreshStatus();
      void pollEvents();
    } else {
      set("failed", `${label}: failed`, txLink(tx.hash));
    }
  } catch (e) {
    console.error(e);
    const h = e?.receipt?.hash || e?.transactionHash;
    set("failed", `${label}: failed`, esc(friendlyError(e)) + (h ? ` ${txLink(h)}` : ""));
  } finally {
    txBusy = false; updateWriteButtons();
  }
}

// Same questions as a browser confirm(), in the page's own style. Resolves to true only on the action button.
function ask(title, lines, action) {
  const d = $("askDialog");
  $("askTitle").textContent = title;
  $("askBody").replaceChildren(...lines.map((l) => Object.assign(document.createElement("p"), { textContent: l })));
  $("askYes").textContent = action;
  d.returnValue = "";
  d.showModal();
  $("askNo").focus();
  return new Promise((done) => d.addEventListener("close", () => done(d.returnValue === "yes"), { once: true }));
}

// Token ids minted in a receipt, read from its CredentialIssued events.
function issuedIds(rc) {
  return rc.logs.map((l) => { try { return iface.parseLog(l); } catch { return null; } })
    .filter((x) => x?.name === "CredentialIssued").map((x) => x.args.tokenId);
}

// ---------------------------------------------------------------------------
// Wallet connection and network check
// ---------------------------------------------------------------------------
async function connect() {
  if (!wallet()) {
    toast("failed", "No wallet found", 'Install <a href="https://metamask.io" target="_blank" rel="noopener">MetaMask</a> and reload this page.');
    return;
  }
  try {
    await wallet().request({ method: "eth_requestAccounts" });
    await syncWallet();
  } catch (e) {
    toast("failed", "Connection failed", esc(friendlyError(e)));
  }
}

async function syncWallet() {
  browserProvider = new ethers.BrowserProvider(wallet()); // fresh provider after any chain change
  const accounts = await browserProvider.send("eth_accounts", []);
  if (!accounts.length) {
    account = signer = null; chainOk = false;
    $("faucetBadge").classList.add("hidden");
    $("connectBtn").textContent = "Connect wallet";
    $("netBadge").className = "badge grey"; $("netBadge").textContent = "Not connected";
    $("switchBtn").classList.add("hidden");
    $("roleBadge").classList.add("hidden");
    updateGates(false, false);
    updateWriteButtons();
    return;
  }
  signer = await browserProvider.getSigner();
  account = await signer.getAddress();
  const { chainId } = await browserProvider.getNetwork();
  chainOk = Number(chainId) === CHAIN_ID;
  $("connectBtn").textContent = short(account);
  $("netBadge").className = `badge ${chainOk ? "green" : "red"}`;
  $("netBadge").textContent = chainOk ? NETWORK_NAME : `Wrong network (${chainId})`;
  $("switchBtn").classList.toggle("hidden", chainOk);
  updateWriteButtons();
  if (!$("studentAddr").value) void loadStudent();
  $("recordsAddr").placeholder = `Leave empty to use your connected wallet (${short(account)})`;
  void refreshBalance();
  await refreshRoles();
}

async function switchToSepolia() {
  try {
    await wallet().request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID_HEX }] });
  } catch (e) {
    if (e.code === 4902 || e?.data?.originalError?.code === 4902) {
      await wallet().request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: CHAIN_ID_HEX, chainName: "Sepolia",
          nativeCurrency: { name: "Sepolia ETH", symbol: "ETH", decimals: 18 },
          rpcUrls: [READ_RPCS[0]], blockExplorerUrls: [EXPLORER],
        }],
      });
    } else {
      toast("failed", "Could not switch network", esc(friendlyError(e)));
    }
  }
}

// Show a faucet link when the wallet has too little test ETH for a few transactions.
async function refreshBalance() {
  if (LOCAL || !account || !chainOk) { $("faucetBadge").classList.add("hidden"); return; }
  try {
    const bal = await readProvider.getBalance(account);
    $("faucetBadge").classList.toggle("hidden", bal >= ethers.parseEther("0.002"));
    $("faucetBadge").title = `Balance: ${Number(ethers.formatEther(bal)).toFixed(4)} SepoliaETH. Free test ETH for gas.`;
  } catch {}
}

async function refreshRoles() {
  if (!account) return;
  const [isAdmin, isIssuer] = await Promise.all([
    readContract.hasRole(ADMIN_ROLE, account),
    readContract.hasRole(ISSUER_ROLE, account),
  ]);
  const rb = $("roleBadge");
  rb.classList.remove("hidden");
  if (isAdmin) { rb.className = "badge blue"; rb.textContent = isIssuer ? "Admin + Issuer" : "Admin"; }
  else if (isIssuer) { rb.className = "badge blue"; rb.textContent = `Issuer: ${await readContract.issuerName(account)}`; }
  else { rb.className = "badge grey"; rb.textContent = "Student or viewer"; }
  updateGates(isAdmin, isIssuer);
}

function updateGates(isAdmin, isIssuer) {
  const g = (el, ok, yes, no) => { el.className = ok ? "notice ok" : "notice"; el.textContent = ok ? yes : no; };
  g($("adminGate"), isAdmin, "Connected as admin.", account ? "The connected wallet is not the admin. Actions here will be rejected." : "Connect the admin wallet to manage issuers.");
  g($("issuerGate"), isIssuer, "Connected as an accredited issuer.", account ? "The connected wallet is not an accredited issuer. Ask the admin to add it." : "Connect an accredited issuer wallet to issue or revoke.");
}

async function refreshStatus() {
  try {
    const paused = await readContract.paused();
    $("pausedBadge").classList.toggle("hidden", !paused);
    $("sysStatus").className = `badge ${paused ? "red" : "green"}`;
    $("sysStatus").textContent = paused ? "System paused" : "System active";
  } catch {}
  refreshRoles().catch(() => {});
  void refreshBalance();
}

// ---------------------------------------------------------------------------
// Hashing and input validation
// ---------------------------------------------------------------------------
async function hashFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  return ethers.keccak256(buf);
}

function mark(el, ok) { el.classList.toggle("invalid", !ok); return ok; }

function checkAddress(el) {
  const v = el.value.trim();
  if (!mark(el, ethers.isAddress(v) && v !== ethers.ZeroAddress)) throw new Error("Enter a valid wallet address (0x followed by 40 hex characters).");
  return ethers.getAddress(v.toLowerCase());
}

function checkHash(el) {
  const v = el.value.trim();
  if (!mark(el, HASH_RE.test(v) && v !== ethers.ZeroHash)) throw new Error("Enter a valid document hash (0x followed by 64 hex characters), or choose the PDF.");
  return v.toLowerCase();
}

function dateToExpiry(el) {
  if (!el.value) { mark(el, true); return 0n; }
  const ts = Math.floor(new Date(`${el.value}T23:59:59`).getTime() / 1000); // end of the chosen day, local time
  if (!mark(el, ts > Date.now() / 1000)) throw new Error("The expiry date must be in the future.");
  return BigInt(ts);
}

function guarded(label, fn) {
  return async () => {
    try { await fn(); } catch (e) { toast("failed", label, esc(e.message)); }
  };
}

// ---------------------------------------------------------------------------
// Verify (public)
// ---------------------------------------------------------------------------
let verifySeal = null;   // the large seal on the Verify page
let verifyRun = 0;       // only the newest check may write its answer
let readReady = null;    // resolves once a read RPC answered

// The hash in groups of four, so two people can compare it by eye. Copying it still gives one clean string.
const hashGrid = (hash) => hash.slice(2).match(/.{4}/g).map((g) => `<span>${g}</span>`).join("");

function showVerifyIntro() {
  verifyRun++;
  verifySeal.reset();
  $("tab-verify").classList.remove("checked");
  $("verifyResult").innerHTML = $("sealHash").innerHTML = "";
  $("verifyHash").value = ""; $("verifyFile").value = "";
  $("verifyBrowse").focus();
}

async function verifyHash(hash) {
  const run = ++verifyRun;
  const out = $("verifyResult");
  $("tab-verify").classList.add("checked");
  $("sealHash").innerHTML = hashGrid(hash);
  [...$("sealHash").children].forEach((el, i) => el.style.setProperty("--i", i)); // they appear one after another
  out.innerHTML = `<div class="result checking"><div class="big">Checking on-chain…</div></div>`;
  const drawn = verifySeal.draw(hash); // ink only: the seal takes no verdict colour before the contract answers
  let status = null, html;
  try { [status, html] = await verdictFor(hash); }
  catch (e) { html = `<div class="result notfound"><div class="big">Could not verify</div><p>${esc(friendlyError(e))}</p></div>`; }
  await drawn;
  if (run !== verifyRun) return;
  out.innerHTML = html + `<button id="verifyAgain" class="btn">Check another PDF</button>`;
  $("verifyAgain").onclick = showVerifyIntro;
  if (status) verifySeal.settle(status);
}

async function verdictFor(hash) {
  await readReady;
  const [status, tokenId, holder, issuer, issuedAt] = await readContract.verify(hash);
  const s = STATUS[Number(status)];
  if (s === "NotFound") {
    return ["notfound", `<div class="result notfound"><div class="big">Not found</div>
      <p>No credential on CredChain matches this document. It may have been altered, or it was never issued.</p>
      <p>Ask for the original PDF file. Opening and re-saving a PDF is enough to change its hash.</p></div>`];
  }
  const [cred, name, active] = await Promise.all([
    readContract.getCredential(tokenId), readContract.issuerName(issuer), readContract.hasRole(ISSUER_ROLE, issuer),
  ]);
  const label = { Valid: "Valid credential", Revoked: "Revoked", Expired: "Genuine, but expired" }[s];
  return [s.toLowerCase(), `<div class="result ${s.toLowerCase()}"><div class="big">${label}</div>
    <div class="issuedby">
      <div class="hint">Issued by</div>
      <div class="name">${esc(name || "(unnamed issuer)")}</div>
      <div class="tip">Check that this matches the university or faculty printed on the PDF. If it doesn't, the certificate is not genuine.</div>
      ${s === "Expired" ? `<div class="warnline">This credential is genuine and was really issued to this holder, but its validity period ended on ${fmtDate(cred.expiresAt)}.</div>` : ""}
      ${active ? "" : `<div class="warnline">This issuer is currently suspended. Credentials it issued before suspension stay valid unless revoked.</div>`}
    </div>
    <dl>
      <dt>Token ID</dt><dd>#${tokenId}</dd>
      <dt>Issuer wallet</dt><dd>${addrLink(issuer)}</dd>
      <dt>Holder</dt><dd>${holder === issuer ? `Held in the issuer's university records ${addrLink(holder)}` : addrLink(holder)}</dd>
      <dt>Issued at</dt><dd>${fmtDate(issuedAt)}</dd>
      <dt>Expires</dt><dd>${fmtDate(cred.expiresAt)}</dd>
      <dt>Checked against</dt><dd>CredChain ${addrLink(CONTRACT_ADDRESS)} ${LOCAL ? "on your local test chain" : `on Sepolia, <a href="${VERIFIED_LINKS.Etherscan}" target="_blank" rel="noopener">verified source</a>`}</dd>
    </dl></div>`];
}

function setupVerify() {
  const dz = $("dropzone"), fileIn = $("verifyFile");
  verifySeal = new Seal($("verifySeal"), { idleHash: ethers.id("CredChain blank seal") });
  verifySeal.start();
  const handle = async (file) => {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
      showVerifyIntro();
      $("verifyResult").innerHTML = `<p class="notice">Please choose a PDF file.</p>`;
      return;
    }
    const h = await hashFile(file);
    $("verifyHash").value = h;
    mark($("verifyHash"), true);
    void verifyHash(h);
  };
  dz.onclick = () => fileIn.click();
  $("verifyBrowse").onclick = (e) => { e.preventDefault(); e.stopPropagation(); fileIn.click(); };
  fileIn.onchange = () => { void handle(fileIn.files[0]); fileIn.value = ""; };
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("over"); verifySeal.hover(true); };
  dz.ondragleave = (e) => { if (dz.contains(e.relatedTarget)) return; dz.classList.remove("over"); verifySeal.hover(false); };
  dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("over"); verifySeal.hover(false); void handle(e.dataTransfer.files[0]); };
  $("verifyBtn").onclick = () => {
    try { void verifyHash(checkHash($("verifyHash"))); }
    catch (e) { $("verifyResult").innerHTML = `<p class="notice">${esc(e.message)}</p>`; }
  };
  // Shareable link: index.html?hash=0x…
  const q = new URLSearchParams(location.search).get("hash");
  if (q && HASH_RE.test(q)) { $("verifyHash").value = q; void verifyHash(q.toLowerCase()); }
}

// ---------------------------------------------------------------------------
// Student
// ---------------------------------------------------------------------------
async function loadStudent() {
  const box = $("studentList");
  const input = $("studentAddr");
  let who = input.value.trim() || account;
  if (!who) { box.innerHTML = `<p class="notice">Connect your wallet or paste an address.</p>`; return; }
  if (!mark(input, !input.value.trim() || ethers.isAddress(who))) { box.innerHTML = `<p class="notice">That is not a valid address.</p>`; return; }
  box.innerHTML = `<p class="hint">Loading…</p>`;
  try {
    const ids = await readContract.credentialsOf(who);
    if (!ids.length) { box.innerHTML = `<p class="notice">No credentials for ${esc(short(who))} yet.</p>`; return; }
    const cards = await Promise.all([...ids].reverse().map(async (id) => {
      const cred = await readContract.getCredential(id);
      const [[status], name] = await Promise.all([readContract.verify(cred.docHash), readContract.issuerName(cred.issuer)]);
      const s = STATUS[Number(status)];
      const link = `${location.origin}${location.pathname}?hash=${cred.docHash}`;
      return `<div class="result cred ${s.toLowerCase()}">
        <canvas class="seal" data-seal="${cred.docHash}" data-status="${s.toLowerCase()}" aria-hidden="true"></canvas>
        <div><div class="big">Credential #${id} <span class="badge ${{ Valid: "green", Revoked: "red", Expired: "amber" }[s]}">${s}</span></div>
        <dl>
          <dt>Issuer</dt><dd>${esc(name || "(unnamed issuer)")} ${addrLink(cred.issuer)}</dd>
          <dt>Issued</dt><dd>${fmtDate(cred.issuedAt)}</dd>
          <dt>Expires</dt><dd>${fmtDate(cred.expiresAt)}</dd>
          <dt>Hash</dt><dd class="mono">${cred.docHash}</dd>
          <dt>Share</dt><dd><a href="${esc(link)}" target="_blank">Verification link</a>${LOCAL ? "" : `
            <a href="${EXPLORER}/nft/${CONTRACT_ADDRESS}/${id}" target="_blank" rel="noopener">Token on Etherscan</a>`}</dd>
        </dl></div></div>`;
    }));
    box.innerHTML = cards.join("");
    stampAll(box);
  } catch (e) {
    box.innerHTML = `<p class="notice">${esc(friendlyError(e))}</p>`;
  }
}

// ---------------------------------------------------------------------------
// Issuer
// ---------------------------------------------------------------------------
// Holding mode: "records" (default, held by a university records wallet) or "student" (soulbound to the student).
const holdMode = () => document.querySelector('input[name="holdMode"]:checked').value;

function applyHoldMode() {
  const rec = holdMode() === "records";
  document.querySelectorAll(".studentOnly").forEach((e) => e.classList.toggle("hidden", rec));
  document.querySelectorAll(".recordsOnly").forEach((e) => e.classList.toggle("hidden", !rec));
  $("recordsBox").classList.toggle("hidden", !rec);
  $("batchText").placeholder = rec ? "0xHash1  # cert-1.pdf\n0xHash2  # cert-2.pdf" : "0xStudent1, 0xHash1\n0xStudent2, 0xHash2";
}

function recordsAddress() {
  const el = $("recordsAddr");
  if (!el.value.trim()) {
    if (!account) throw new Error("Connect your wallet, or type a records wallet address.");
    mark(el, true);
    return account;
  }
  return checkAddress(el);
}

// Warn about student addresses that are almost certainly a mistake (soulbound: no fixing later).
async function studentWarnings(addr) {
  const w = [];
  if (account && addr === account) w.push("this is your own connected wallet");
  const [isIssuer, isAdmin, code] = await Promise.all([
    readContract.hasRole(ISSUER_ROLE, addr), readContract.hasRole(ADMIN_ROLE, addr), readProvider.getCode(addr),
  ]);
  if (isIssuer) w.push("this address is an issuer");
  if (isAdmin) w.push("this address is the admin");
  if (code && code !== "0x") w.push("this address is a smart contract, not a personal wallet");
  return w;
}

function requireConfirm(id) {
  const el = $(id);
  if (!el.checked) { el.parentElement.classList.add("warnline"); throw new Error("Tick the box to confirm you double-checked the student address."); }
  el.parentElement.classList.remove("warnline");
}

function parseBatch() {
  const el = $("batchText");
  const lines = el.value.split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean);
  const students = [], hashes = [], seen = new Set();
  if (!lines.length) { mark(el, false); throw new Error("Add at least one line: studentAddress, documentHash"); }
  if (lines.length > 50) { mark(el, false); throw new Error(`Too many lines (${lines.length}). The maximum is 50 per batch.`); }
  const rec = holdMode() === "records";
  const holder = rec ? recordsAddress() : null;
  lines.forEach((line, i) => {
    const parts = line.split(/[,;\s]+/);
    if (rec && parts.length > 1) { mark(el, false); throw new Error(`Line ${i + 1}: in university-records mode, list only the document hash (no student address).`); }
    const [a, h] = rec ? [holder, parts[0]] : parts;
    if (!rec && parts.length === 1 && HASH_RE.test(parts[0])) { mark(el, false); throw new Error(`Line ${i + 1}: missing student address. Write "studentAddress, documentHash", or choose University records at the top.`); }
    if (!rec && /STUDENT_ADDRESS/i.test(a || "")) { mark(el, false); throw new Error(`Line ${i + 1}: replace STUDENT_ADDRESS with the student's wallet.`); }
    if (!ethers.isAddress(a || "") || a === ethers.ZeroAddress) { mark(el, false); throw new Error(`Line ${i + 1}: invalid student address.`); }
    if (!HASH_RE.test(h || "") || h === ethers.ZeroHash) { mark(el, false); throw new Error(`Line ${i + 1}: invalid document hash.`); }
    if (seen.has(h.toLowerCase())) { mark(el, false); throw new Error(`Line ${i + 1}: the same document hash appears twice.`); }
    seen.add(h.toLowerCase());
    students.push(ethers.getAddress(a.toLowerCase()));
    hashes.push(h.toLowerCase());
  });
  mark(el, true);
  return { students, hashes };
}

// The seal beside the issue form shows which document is about to be issued.
let issueSeal = null, issueSealHash = "";
function syncIssueSeal() {
  const v = $("issHash").value.trim().toLowerCase();
  const ok = HASH_RE.test(v);
  if (ok ? v === issueSealHash : !issueSealHash) return;
  issueSealHash = ok ? v : "";
  $("issSealBox").classList.remove("issued");
  $("issSealNote").textContent = ok ? "Seal of the chosen document" : "Choose a PDF to see its seal";
  ok ? issueSeal.draw(v, 1000) : issueSeal.reset();
}
function pressIssueSeal(id) {
  $("issSealBox").classList.add("issued");
  $("issSealNote").textContent = `Credential #${id} issued`;
  issueSeal.settle("valid");
}

function setupIssuer() {
  issueSeal = new Seal($("issSeal"), { idleHash: ethers.id("CredChain blank seal"), idleAlpha: 0.35 });
  issueSeal.start();
  $("issHash").oninput = syncIssueSeal;
  $("issFile").onchange = async () => {
    const f = $("issFile").files[0];
    if (f) { $("issHash").value = await hashFile(f); mark($("issHash"), true); syncIssueSeal(); }
  };
  $("batchFiles").onchange = async () => {
    const lines = [];
    const rec = holdMode() === "records";
    for (const f of $("batchFiles").files) {
      const h = await hashFile(f), name = f.name.replace(/#/g, "");
      lines.push(rec ? `${h}  # ${name}` : `STUDENT_ADDRESS, ${h}  # ${name}`);
    }
    const t = $("batchText");
    t.value = (t.value.trim() ? t.value.trim() + "\n" : "") + lines.join("\n");
    toast("info", "PDFs hashed", rec ? `${lines.length} hashes added.` : "Replace each STUDENT_ADDRESS with the student's wallet.");
  };
  document.querySelectorAll('input[name="holdMode"]').forEach((r) => (r.onchange = applyHoldMode));
  applyHoldMode();
  $("issStudent").oninput = () => {
    const v = $("issStudent").value.trim(), out = $("issCheck");
    if (!v) { out.textContent = ""; return; }
    if (!ethers.isAddress(v)) { out.innerHTML = `<span class="warnline">Not a valid address yet.</span>`; return; }
    const a = ethers.getAddress(v.toLowerCase());
    out.innerHTML = `Issuing to <code>${a.slice(0, 6)}<strong>${a.slice(6, -4)}</strong>${a.slice(-4)}</code>. Compare it with the address the student gave you, character by character.`;
  };
  $("issueBtn").onclick = guarded("Issue credential", async () => {
    const rec = holdMode() === "records";
    const student = rec ? recordsAddress() : checkAddress($("issStudent"));
    const hash = checkHash($("issHash"));
    const exp = dateToExpiry($("issExpiry"));
    const uri = $("issUri").value.trim();
    if (!rec) {
      const w = await studentWarnings(student);
      if (w.length) throw new Error(`Check the student address: ${w.join("; ")}. To keep it in university records instead, choose that option at the top.`);
      requireConfirm("issConfirm");
    }
    await runTx("Issue credential", "issue", [student, hash, exp, uri], (rc) => {
      const [id] = issuedIds(rc);
      if (id !== undefined) toast("confirmed", `Credential #${id} issued`, `Share this verify link with the student: <a href="?hash=${hash}" target="_blank">verify #${id}</a>`);
      if (id !== undefined) pressIssueSeal(id);
      issueSealHash = "";
      $("issStudent").value = $("issHash").value = $("issUri").value = ""; $("issFile").value = "";
      $("issConfirm").checked = false; $("issCheck").textContent = "";
    });
  });
  $("batchBtn").onclick = guarded("Batch issue", async () => {
    const { students, hashes } = parseBatch();
    const exp = dateToExpiry($("batchExpiry"));
    if (holdMode() === "student") {
      for (const [i, a] of students.entries()) {
        const w = await studentWarnings(a);
        if (w.length) throw new Error(`Line ${i + 1}: ${w.join("; ")}.`);
      }
      requireConfirm("batchConfirm");
    }
    await runTx(`Batch issue (${students.length})`, "batchIssue", [students, hashes, exp], (rc) => {
      const ids = issuedIds(rc);
      toast("confirmed", `${ids.length} credentials issued`, ids.length ? `Token IDs #${ids[0]} to #${ids[ids.length - 1]}` : ""); $("batchText").value = ""; $("batchConfirm").checked = false; });
  });
  $("revokeBtn").onclick = guarded("Revoke", async () => {
    const idEl = $("revId");
    const id = Number(idEl.value);
    if (!mark(idEl, Number.isInteger(id) && id >= 1)) throw new Error("Enter a token ID (a whole number, 1 or more).");
    const reason = Number($("revReason").value);
    let cred;
    try { cred = await readContract.getCredential(id); } catch (e) { throw new Error(friendlyError(e)); }
    const [nm, holder] = await Promise.all([readContract.issuerName(cred.issuer), readContract.ownerOf(id)]);
    if (cred.revoked) throw new Error(`Credential #${id} is already revoked.`);
    if (!(await ask(`Revoke credential #${id}?`, [`Issued by: ${nm || cred.issuer}`, `Holder: ${holder}`, `Reason: ${REASONS[reason]}`, "This cannot be undone."], "Revoke"))) return;
    await runTx(`Revoke #${id}`, "revoke", [id, reason]);
  });
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
function setupAdmin() {
  $("addIssuerBtn").onclick = guarded("Add issuer", async () => {
    const addr = checkAddress($("addIssuerAddr"));
    const nameEl = $("addIssuerName");
    const name = nameEl.value.trim();
    if (!mark(nameEl, name.length >= 2)) throw new Error("Enter the issuer's display name.");
    await runTx("Add issuer", "addIssuer", [addr, name], () => { $("addIssuerAddr").value = nameEl.value = ""; });
  });
  $("suspendBtn").onclick = guarded("Suspend issuer", async () => {
    const addr = checkAddress($("suspendAddr"));
    if (!(await readContract.hasRole(ISSUER_ROLE, addr))) throw new Error("That address is not an active issuer.");
    const nm = await readContract.issuerName(addr);
    if (!(await ask(`Suspend issuer "${nm || addr}"?`, ["They will no longer be able to issue or revoke. Credentials they already issued stay valid unless revoked."], "Suspend issuer"))) return;
    await runTx("Suspend issuer", "suspendIssuer", [addr], () => { $("suspendAddr").value = ""; });
  });
  $("pauseBtn").onclick = () => runTx("Pause contract", "pause", []);
  $("unpauseBtn").onclick = () => runTx("Unpause contract", "unpause", []);
}

async function renderIssuers() {
  const box = $("issuerTable");
  if (!issuers.size) { box.innerHTML = `<p class="hint">No issuers yet.</p>`; return; }
  const rows = await Promise.all([...issuers].map(async (a) => {
    const [active, name] = await Promise.all([readContract.hasRole(ISSUER_ROLE, a), readContract.issuerName(a)]);
    return `<tr><td>${esc(name || "-")}</td><td>${addrLink(a)}</td>
      <td><span class="badge ${active ? "green" : "red"}">${active ? "Active" : "Suspended"}</span></td>
      <td>${active ? `<button class="btn" data-suspend="${a}">Suspend…</button>` : ""}</td></tr>`;
  }));
  box.innerHTML = `<table><tr><th>Name</th><th>Address</th><th>Status</th><th></th></tr>${rows.join("")}</table>`;
  box.querySelectorAll("[data-suspend]").forEach((b) => (b.onclick = () => { $("suspendAddr").value = b.dataset.suspend; $("suspendAddr").focus(); }));
}

// ---------------------------------------------------------------------------
// Event listening (polls getLogs so it works with or without a wallet)
// ---------------------------------------------------------------------------
const WATCHED = new Set(["IssuerAdded", "IssuerSuspended", "CredentialIssued", "CredentialRevoked", "Paused", "Unpaused"]);

function describe(ev) {
  const a = ev.args;
  switch (ev.fragment.name) {
    case "IssuerAdded": return `Issuer added: <strong>${esc(a.name)}</strong> ${addrLink(a.issuer)}`;
    case "IssuerSuspended": return `Issuer suspended: ${addrLink(a.issuer)}`;
    case "CredentialIssued": return `Credential #${a.tokenId} issued to ${addrLink(a.student)} by ${addrLink(a.issuer)}`;
    case "CredentialRevoked": return `Credential #${a.tokenId} revoked (${REASONS[Number(a.reason)] || a.reason})`;
    case "Paused": return `Contract paused`;
    case "Unpaused": return `Contract unpaused`;
  }
}

const docHashes = new Map(); // token id -> document hash, so a revocation can show the same seal
// Seals added while the page was hidden had no size yet.
const repaintFeed = () => document.querySelectorAll("#feed canvas").forEach((c) => stampSeal(c, c.dataset.hash, c.dataset.tone));
let polling = false;
async function pollEvents(initial = false) {
  if (polling || !readContract) return;
  polling = true;
  try {
    const head = await readProvider.getBlockNumber();
    if (head <= lastScanned) return;
    const found = (await readEvents(readContract, lastScanned + 1, head)).filter((l) => l.fragment && WATCHED.has(l.fragment.name));
    lastScanned = head;
    if (!found.length) return;
    let issuersChanged = false, mine = false;
    const feed = $("feed");
    for (const ev of found) {
      const n = ev.fragment.name;
      if (n === "IssuerAdded" || n === "IssuerSuspended") { issuers.add(ev.args.issuer); issuersChanged = true; }
      if (n === "Paused" || n === "Unpaused") void refreshStatus();
      if (account && n === "CredentialIssued" && ev.args.student === account) mine = true;
      if (n === "CredentialIssued") docHashes.set(ev.args.tokenId, ev.args.docHash);
      const sealed = n.startsWith("Credential") && docHashes.get(ev.args.tokenId);
      const div = document.createElement("div");
      div.className = `ev${initial ? "" : " new"}`;
      div.innerHTML = `${sealed ? `<canvas class="seal" aria-hidden="true"></canvas>` : `<span class="nomark"></span>`}
        <span class="what">${describe(ev)}</span> <span class="hint">Block ${ev.blockNumber} ${txLink(ev.transactionHash)}</span>`;
      $("feedEmpty")?.remove();
      div.onanimationend = () => div.classList.remove("new"); // flash once, the first time it is seen
      feed.prepend(div);
      if (sealed) {
        const c = div.querySelector("canvas");
        c.dataset.hash = sealed; c.dataset.tone = n === "CredentialRevoked" ? "revoked" : "ink";
        stampSeal(c, sealed, c.dataset.tone);
      }
      if (!initial) toast("info", "New on-chain event", describe(ev));
    }
    if (issuersChanged) void renderIssuers();
    if (mine && !initial) { toast("confirmed", "You received a new credential!", ""); void loadStudent(); }
  } catch (e) {
    console.warn("Event poll failed:", e.shortMessage || e.message);
  } finally {
    polling = false;
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
// The line under the menu slides to the open page.
function moveTabLine() {
  const b = document.querySelector("#tabs button.active"), l = $("tabLine");
  l.style.width = `${b.offsetWidth}px`; l.style.transform = `translateX(${b.offsetLeft}px)`;
  b.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function setupTabs() {
  new ResizeObserver(moveTabLine).observe($("tabs"));
  void document.fonts?.ready.then(moveTabLine);
  document.querySelectorAll("#tabs button").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll("#tabs button").forEach((x) => { x.classList.toggle("active", x === b); x === b ? x.setAttribute("aria-current", "page") : x.removeAttribute("aria-current"); });
      moveTabLine();
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("hidden", t.id !== `tab-${b.dataset.tab}`));
      if (b.dataset.tab === "student") void loadStudent();
      if (b.dataset.tab === "activity") repaintFeed();
    };
  });
}

async function main() {
  if (!LOCAL) $("contractLink").href = `${EXPLORER}/address/${CONTRACT_ADDRESS}`;
  $("contractLink").textContent = CONTRACT_ADDRESS;
  $("faucetBadge").href = $("faucetLink").href = FAUCET_URL;
  $("verifiedLinks").innerHTML = "Source verified on " + Object.entries(VERIFIED_LINKS)
    .map(([n, u]) => `<a href="${u}" target="_blank" rel="noopener">${n}</a>`).join(", ");
  $("etherscanRead").href = `${EXPLORER}/address/${CONTRACT_ADDRESS}#readContract`;
  $("verifyContract").textContent = CONTRACT_ADDRESS;
  if (LOCAL) { // Etherscan, the faucet and "Sepolia" only make sense for the real deployment
    document.querySelectorAll(".sepoliaOnly").forEach((e) => e.classList.add("hidden"));
    document.querySelectorAll(".localOnly").forEach((e) => e.classList.remove("hidden"));
    document.querySelectorAll(".networkName").forEach((e) => { e.textContent = NETWORK_NAME; });
  }
  stampSeal($("brandSeal"), CONTRACT_ADDRESS + "0".repeat(24)); // the site's own seal is drawn from the contract address
  setupTabs();
  $("connectBtn").onclick = connect;
  $("switchBtn").onclick = switchToSepolia;
  $("studentLoad").onclick = loadStudent;
  setupIssuer();
  setupAdmin();
  updateWriteButtons();

  readReady = initReadProvider();
  readReady.catch(() => {}); // reported just below, and by any check that is waiting for it
  setupVerify();
  try {
    await readReady;
  } catch (e) {
    toast("failed", "Offline", esc(e.message));
    return;
  }
  void checkContract();
  void refreshStatus();
  void pollEvents(true);
  setInterval(pollEvents, 12000);

  if (wallet()) {
    wallet().on?.("accountsChanged", () => syncWallet());
    wallet().on?.("chainChanged", () => syncWallet());
    syncWallet().catch(() => {}); // restore an already-approved connection silently
  }
}

void main();
