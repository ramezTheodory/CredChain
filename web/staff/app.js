// CredChain Staff Portal: plain JavaScript + ethers v6 (vendored, no build step).
// Talks to the same deployed contract as the public front end. Never handles private keys:
// every write is signed in the staff member's own wallet (MetaMask).
import { ethers } from "../vendor/ethers.min.js";
import { CONTRACT_ADDRESS, DEPLOY_BLOCK, CHAIN_ID, CHAIN_ID_HEX, EXPLORER, READ_RPCS, ABI, LOCAL, NETWORK_NAME, wallet, PUBLIC_VERIFY_URL } from "../config.js";

// ---------------------------------------------------------------------------
// Constants and state
// ---------------------------------------------------------------------------
const iface = new ethers.Interface(ABI);
const ISSUER_ROLE = ethers.id("ISSUER_ROLE");
const ADMIN_ROLE = ethers.ZeroHash;
const STATUS = ["NotFound", "Valid", "Revoked", "Expired"];
const REASONS = { 1: "Issued in error", 2: "Fraud", 3: "Withdrawn" };
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const WATCHED = new Set(["IssuerAdded", "IssuerSuspended", "CredentialIssued", "CredentialRevoked", "Paused", "Unpaused"]);
const CHUNK = 2000; // free RPCs cap the getLogs block range

let readProvider = null, readContract = null;
let browserProvider = null, signer = null, account = null, chainOk = false;
let role = { admin: false, issuer: false, name: "" };
let paused = false;
let lastScanned = DEPLOY_BLOCK - 1;
let synced = false;

const events = [];                 // every watched event, oldest first
const creds = new Map();           // tokenId(string) -> credential record
const issuers = new Map();         // address -> { name, active, addedBlock }
const blockTime = new Map();       // blockNumber -> unix seconds

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const addrLink = (a) => LOCAL ? `<span class="mono" title="${a}">${short(a)}</span>` : `<a href="${EXPLORER}/address/${a}" target="_blank" rel="noopener" class="mono" title="${a}">${short(a)}</a>`;
const txLink = (h, label = "Etherscan ↗") => LOCAL ? `<span class="mono" title="${h}">tx ${short(h)}</span>` : `<a href="${EXPLORER}/tx/${h}" target="_blank" rel="noopener">${label}</a>`;
const fmtDate = (ts) => (!ts || Number(ts) === 0 ? "Never" : new Date(Number(ts) * 1000).toLocaleString());
const fmtDay = (ts) => (!ts ? "…" : new Date(Number(ts) * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }));
const verifyLink = (hash) => `${PUBLIC_VERIFY_URL}?hash=${hash}`;
const issuerLabel = (a) => esc(issuers.get(a)?.name || "(unnamed issuer)");

// ---------------------------------------------------------------------------
// Read provider (no wallet needed)
// ---------------------------------------------------------------------------
async function initReadProvider() {
  const network = ethers.Network.from(CHAIN_ID);
  for (const url of READ_RPCS) {
    try {
      const p = new ethers.JsonRpcProvider(url, network, { staticNetwork: network });
      await p.getBlockNumber();
      readProvider = p;
      readContract = new ethers.Contract(CONTRACT_ADDRESS, ABI, p);
      return;
    } catch (e) {
      console.warn("RPC failed, trying next:", url, e.shortMessage || e.message);
    }
  }
  if (LOCAL) throw new Error("The local test chain is not running. Start it with: npm run local");
  if (wallet()) {
    readProvider = new ethers.BrowserProvider(wallet());
    readContract = new ethers.Contract(CONTRACT_ADDRESS, ABI, readProvider);
  } else {
    throw new Error("Could not reach any Sepolia RPC. Check your internet connection.");
  }
}

// ---------------------------------------------------------------------------
// Errors in plain words
// ---------------------------------------------------------------------------
function decodeRevert(e) {
  if (e?.revert?.name) return e.revert;
  const seen = new Set(), stack = [e];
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
  if (code === "ACTION_REJECTED" || code === 4001) return "You cancelled the request in your wallet. Nothing was sent.";
  if (code === "INSUFFICIENT_FUNDS") return "Not enough Sepolia ETH to pay for gas. Get some from a Sepolia faucet.";
  const r = decodeRevert(e);
  if (r) {
    const a = r.args || [];
    switch (r.name) {
      case "AccessControlUnauthorizedAccount":
        return a[1] === ISSUER_ROLE ? "This wallet is not an accredited issuer (or it was suspended). Ask the registrar." : "Only the registrar (admin wallet) can do this.";
      case "EnforcedPause": return "The contract is paused by the registrar. Issuing is temporarily disabled.";
      case "ExpectedPause": return "The contract is not paused.";
      case "Soulbound": return "Credentials are soulbound and cannot be transferred.";
      case "ZeroAddress": return "The address cannot be the zero address.";
      case "ZeroHash": return "The document hash cannot be zero.";
      case "DuplicateHash": return `This exact document was already issued (${short(a[0])}). Each PDF can be issued only once.`;
      case "NotIssuerOf": return `Only the issuer that created credential #${a[0]} (while still accredited) or the registrar can revoke it.`;
      case "AlreadyRevoked": return `Credential #${a[0]} is already revoked.`;
      case "LengthMismatch": return "The number of students and hashes must match.";
      case "InvalidExpiry": return "The expiry date must be in the future.";
      case "InvalidReason": return "Choose a reason code (1, 2 or 3).";
      case "BatchTooLarge": return `Batch too large (${a[0]}). The maximum is 50 per transaction.`;
      case "ERC721NonexistentToken": return `No credential exists with token ID ${a[0]}.`;
      default: return `The contract rejected the transaction: ${r.name}`;
    }
  }
  if (code === "NETWORK_ERROR") return "Network error. Check your connection and that the wallet is on Sepolia.";
  return e?.shortMessage || e?.reason || e?.message || String(e);
}

// ---------------------------------------------------------------------------
// Toasts and transactions
// ---------------------------------------------------------------------------
function toast(state, title, body) {
  const el = document.createElement("div");
  el.innerHTML = `<button class="x" title="Dismiss">×</button><strong></strong><div class="body"></div>`;
  el.querySelector(".x").onclick = () => el.remove();
  $("toasts").prepend(el);
  const set = (s, t, b) => {
    el.className = `toast ${s}`;
    el.querySelector("strong").innerHTML = (s === "pending" ? `<span class="spinner"></span> ` : "") + esc(t);
    el.querySelector(".body").innerHTML = b || "";
    if (s === "confirmed" || s === "info") setTimeout(() => el.remove(), 12000);
  };
  set(state, title, body);
  return set;
}

function guarded(label, fn) {
  return async () => { try { await fn(); } catch (e) { toast("failed", label, esc(e.message)); } };
}

async function runTx(label, method, args, onDone) {
  if (!signer) { toast("failed", label, "Connect your staff wallet first."); return null; }
  if (!chainOk) { toast("failed", label, "Your wallet is on the wrong network. Click “Switch to Sepolia”."); return null; }
  const c = new ethers.Contract(CONTRACT_ADDRESS, ABI, signer);
  const set = toast("pending", label, "Running a free dry-run first…");
  try {
    await c[method].staticCall(...args); // catches reverts with a readable reason before any gas is spent
    set("pending", label, "Please confirm in your wallet.");
    const tx = await c[method](...args);
    set("pending", label, `Submitted. Waiting for a block… ${txLink(tx.hash)}`);
    const rc = await tx.wait();
    if (rc.status === 1) {
      set("confirmed", `${label}: done`, `Confirmed in block ${rc.blockNumber}. ${txLink(tx.hash)}`);
      try { onDone?.(rc); } catch (err) { console.error(err); }
      refreshStatus();
      poll();
      return rc;
    }
    set("failed", `${label}: failed`, txLink(tx.hash));
  } catch (e) {
    console.error(e);
    const h = e?.receipt?.hash || e?.transactionHash;
    set("failed", `${label}: not completed`, esc(friendlyError(e)) + (h ? ` ${txLink(h)}` : ""));
  }
  return null;
}

// ---------------------------------------------------------------------------
// Wallet and roles
// ---------------------------------------------------------------------------
async function connect() {
  if (!wallet()) {
    toast("failed", "No wallet found", 'Install <a href="https://metamask.io" target="_blank" rel="noopener">MetaMask</a>, then reload. The portal must be opened at an http:// address, not by double-clicking index.html.');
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
  browserProvider = new ethers.BrowserProvider(wallet());
  const accounts = await browserProvider.send("eth_accounts", []);
  if (!accounts.length) {
    account = signer = null; chainOk = false;
    role = { admin: false, issuer: false, name: "" };
    $("connectBtn").classList.remove("hidden");
    $("netBadge").className = "badge grey"; $("netBadge").textContent = "Not connected";
    $("switchBtn").classList.add("hidden");
    renderIdentity(); renderAll();
    return;
  }
  signer = await browserProvider.getSigner();
  account = await signer.getAddress();
  const { chainId } = await browserProvider.getNetwork();
  chainOk = Number(chainId) === CHAIN_ID;
  $("connectBtn").classList.add("hidden");
  $("netBadge").className = `badge ${chainOk ? "green" : "red"}`;
  $("netBadge").textContent = chainOk ? `● ${NETWORK_NAME}` : `Wrong network (${chainId})`;
  $("switchBtn").classList.toggle("hidden", chainOk);
  await refreshRoles();
}

async function switchToSepolia() {
  try {
    await wallet().request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID_HEX }] });
  } catch (e) {
    if (e.code === 4902 || e?.data?.originalError?.code === 4902) {
      await wallet().request({
        method: "wallet_addEthereumChain",
        params: [{ chainId: CHAIN_ID_HEX, chainName: "Sepolia", nativeCurrency: { name: "Sepolia ETH", symbol: "ETH", decimals: 18 }, rpcUrls: [READ_RPCS[0]], blockExplorerUrls: [EXPLORER] }],
      });
    } else {
      toast("failed", "Could not switch network", esc(friendlyError(e)));
    }
  }
}

async function refreshRoles() {
  if (!account) return;
  const [admin, issuer, name] = await Promise.all([
    readContract.hasRole(ADMIN_ROLE, account), readContract.hasRole(ISSUER_ROLE, account), readContract.issuerName(account),
  ]);
  role = { admin, issuer, name };
  renderIdentity();
  renderAll();
}

async function refreshStatus() {
  try {
    paused = await readContract.paused();
    $("pausedBadge").classList.toggle("hidden", !paused);
    $("sysPaused").innerHTML = paused ? `<span class="badge red">Paused</span> issuing disabled` : `<span class="badge green">Operational</span>`;
  } catch {}
  refreshRoles().catch(() => {});
}

function renderIdentity() {
  const av = $("avatar");
  if (!account) {
    av.textContent = "?"; $("idName").textContent = "Guest (read-only)"; $("idRole").textContent = "Connect your staff wallet";
  } else {
    const label = role.admin ? "Registrar" : role.issuer ? (role.name || "Issuer") : short(account);
    av.textContent = label.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
    $("idName").textContent = label;
    $("idRole").textContent = [role.admin && "Admin", role.issuer && "Issuer", !role.admin && !role.issuer && "No staff role"].filter(Boolean).join(" + ") + ` · ${short(account)}`;
  }
  // lock nav items the wallet can't use (still viewable, with an explanation)
  const can = { issuer: role.issuer, admin: role.admin, issuerOrAdmin: role.issuer || role.admin };
  document.querySelectorAll("#nav [data-need]").forEach((b) => b.classList.toggle("locked", !can[b.dataset.need]));
  const gate = (id, ok, what) => {
    $(id).innerHTML = ok ? "" : `<div class="callout ${account ? "amber" : ""}">${account
      ? `The connected wallet ${short(account)} ${what}. You can look around, but the contract will reject the transaction.`
      : `You're browsing read-only. Connect the wallet the registrar accredited to use this page.`}</div>`;
  };
  gate("issueGate", role.issuer, "is not an accredited issuer");
  gate("batchGate", role.issuer, "is not an accredited issuer");
  gate("revokeGate", role.issuer || role.admin, "is neither an issuer nor the registrar");
  gate("adminGate", role.admin, "is not the registrar (admin) wallet");
}

// ---------------------------------------------------------------------------
// On-chain history (getLogs polling, works with or without a wallet)
// ---------------------------------------------------------------------------
let polling = false;
async function poll() {
  if (polling || !readContract) return;
  polling = true;
  const fresh = [];
  try {
    const head = await readProvider.getBlockNumber();
    for (let from = lastScanned + 1; from <= head; from += CHUNK) {
      const to = Math.min(from + CHUNK - 1, head);
      const logs = await readContract.queryFilter("*", from, to);
      for (const l of logs) if (l.fragment && WATCHED.has(l.fragment.name)) fresh.push(l);
      lastScanned = to;
    }
    $("sysBlock").textContent = `block ${lastScanned.toLocaleString()}`;
    for (const l of fresh) await ingest(l);
    if (fresh.length && synced) {
      for (const l of fresh) {
        const ev = events.find((e) => e.tx === l.transactionHash && e.logIndex === l.index);
        if (ev && !same(ev.actor, account)) toast("info", "New on-chain activity", esc(describe(ev).text));
      }
    }
    if (fresh.length || !synced) {
      synced = true;
      await refreshIssuerStatus();
      await fillTimes();
      renderAll();
    }
  } catch (e) {
    console.warn("Poll failed:", e.shortMessage || e.message);
  } finally {
    polling = false;
  }
}

async function ingest(l) {
  const n = l.fragment.name, a = l.args;
  const ev = { name: n, block: l.blockNumber, tx: l.transactionHash, logIndex: l.index, args: a, actor: null };
  if (n === "CredentialIssued") {
    const id = a.tokenId.toString();
    ev.actor = a.issuer;
    let expiresAt = 0n;
    try { expiresAt = (await readContract.getCredential(a.tokenId)).expiresAt; } catch {}
    creds.set(id, { id: Number(a.tokenId), student: a.student, issuer: a.issuer, hash: a.docHash, block: l.blockNumber, tx: l.transactionHash, expiresAt: Number(expiresAt), revoked: false, reason: 0 });
  } else if (n === "CredentialRevoked") {
    const c = creds.get(a.tokenId.toString());
    if (c) { c.revoked = true; c.reason = Number(a.reason); c.revokeTx = l.transactionHash; }
    ev.actor = null; // revoke event doesn't name the sender; look it up below
    try { ev.actor = (await readProvider.getTransaction(l.transactionHash))?.from || null; } catch {}
  } else if (n === "IssuerAdded") {
    const prev = issuers.get(a.issuer);
    issuers.set(a.issuer, { name: a.name, active: true, addedBlock: prev?.addedBlock ?? l.blockNumber });
  } else if (n === "IssuerSuspended") {
    const prev = issuers.get(a.issuer) || { name: "", addedBlock: l.blockNumber };
    issuers.set(a.issuer, { ...prev, active: false });
  }
  if (["IssuerAdded", "IssuerSuspended", "Paused", "Unpaused"].includes(n)) {
    try { ev.actor = (await readProvider.getTransaction(l.transactionHash))?.from || null; } catch {}
  }
  if (n === "Paused" || n === "Unpaused") refreshStatus();
  events.push(ev);
}

async function refreshIssuerStatus() {
  await Promise.all([...issuers.keys()].map(async (a) => {
    try { issuers.get(a).active = await readContract.hasRole(ISSUER_ROLE, a); } catch {}
  }));
}

async function fillTimes() {
  const want = [...new Set(events.slice(-200).map((e) => e.block).concat([...creds.values()].map((c) => c.block)))].filter((b) => !blockTime.has(b));
  for (let i = 0; i < want.length; i += 10) {
    await Promise.all(want.slice(i, i + 10).map(async (b) => {
      try { blockTime.set(b, (await readProvider.getBlock(b)).timestamp); } catch {}
    }));
  }
}

function credStatus(c) {
  if (c.revoked) return "Revoked";
  if (c.expiresAt && Date.now() / 1000 > c.expiresAt) return "Expired";
  return "Valid";
}
const statusBadge = (s) => `<span class="badge ${{ Valid: "green", Revoked: "red", Expired: "amber" }[s]}">${s}</span>`;

function describe(ev) {
  const a = ev.args;
  switch (ev.name) {
    case "CredentialIssued": return { ico: "🎓", cls: "issued", text: `Credential #${a.tokenId} issued`, html: `Credential <strong>#${a.tokenId}</strong> issued to ${addrLink(a.student)} by <strong>${issuerLabel(a.issuer)}</strong>` };
    case "CredentialRevoked": return { ico: "⊘", cls: "revoked", text: `Credential #${a.tokenId} revoked`, html: `Credential <strong>#${a.tokenId}</strong> revoked · reason ${Number(a.reason)} (${REASONS[Number(a.reason)] || "?"})` };
    case "IssuerAdded": return { ico: "🏛", cls: "", text: `Issuer accredited: ${a.name}`, html: `Issuer accredited: <strong>${esc(a.name)}</strong> ${addrLink(a.issuer)}` };
    case "IssuerSuspended": return { ico: "⛔", cls: "suspended", text: "Issuer suspended", html: `Issuer suspended: <strong>${issuerLabel(a.issuer)}</strong> ${addrLink(a.issuer)}` };
    case "Paused": return { ico: "⏸", cls: "pause", text: "Contract paused", html: "Contract <strong>paused</strong> by the registrar" };
    case "Unpaused": return { ico: "▶", cls: "pause", text: "Contract unpaused", html: "Contract <strong>unpaused</strong>" };
  }
  return { ico: "•", cls: "", text: ev.name, html: esc(ev.name) };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function renderAll() {
  renderDashboard();
  renderRegistry();
  renderActivity();
  renderIssuers();
  renderIssuePreview();
}

function renderDashboard() {
  const all = [...creds.values()];
  const mine = account ? all.filter((c) => same(c.issuer, account)) : [];
  const showMine = role.issuer && !role.admin;
  const set = showMine ? mine : all;
  $("kpiIssued").textContent = synced ? set.length : "–";
  $("kpiIssuedSub").textContent = showMine ? `by your wallet (${all.length} in total)` : "all issuers";
  $("kpiValid").textContent = synced ? set.filter((c) => credStatus(c) === "Valid").length : "–";
  const rev = set.filter((c) => c.revoked);
  $("kpiRevoked").textContent = synced ? rev.length : "–";
  $("kpiRevokedSub").textContent = rev.length ? Object.entries(REASONS).map(([k, v]) => `${rev.filter((c) => c.reason === +k).length} ${v.toLowerCase()}`).join(" · ") : "none";
  const act = [...issuers.values()].filter((i) => i.active).length;
  $("kpiIssuers").textContent = synced ? act : "–";
  $("kpiIssuersSub").textContent = `${issuers.size - act} suspended`;

  if (account && (role.admin || role.issuer)) {
    $("welcomeTitle").textContent = `Welcome back, ${role.admin ? "Registrar" : role.name || "Issuer"}`;
    $("welcomeText").textContent = role.admin
      ? "You manage accreditation for every issuer on CredChain. Review the roster, watch the activity log, and use the emergency stop if a wallet is compromised."
      : "Your wallet is accredited to issue credentials. Every credential you sign is recorded under your name and can be verified by anyone, forever.";
  }

  const recent = events.slice(-8).reverse();
  $("dashFeed").innerHTML = !synced ? `<p class="hint">Loading on-chain history…</p>` : recent.length ? recent.map(evRow).join("") : `<p class="empty">No activity yet.</p>`;

  let access;
  if (!account) access = `<p>You're browsing <strong>read-only</strong>. Everything here is public on-chain data.</p><p class="hint">To issue or revoke, connect the wallet your registrar accredited. Your wallet is your staff ID; there are no passwords.</p>`;
  else {
    const items = [
      [role.issuer, "Issue and batch issue credentials", "Needs ISSUER_ROLE"],
      [role.issuer || role.admin, "Revoke credentials", role.admin ? "Any credential (admin)" : "Only ones your wallet issued"],
      [role.admin, "Accredit / suspend issuers, pause", "Needs admin role"],
      [true, "View registry, roster and audit log", "Public"],
    ];
    access = `<dl class="kv"><dt>Wallet</dt><dd>${addrLink(account)}</dd><dt>Acting as</dt><dd>${esc(role.admin ? "Registrar (admin)" : role.issuer ? role.name || "Issuer" : "No staff role")}</dd></dl>
      <ul class="small" style="padding-left:18px;margin:10px 0 0">${items.map(([ok, t, h]) => `<li>${ok ? "✅" : "🔒"} ${t} <span class="hint">· ${h}</span></li>`).join("")}</ul>`;
    if (role.issuer && !role.name) access += `<div class="callout amber">Your issuer wallet has no display name. Ask the registrar to re-accredit it with a name.</div>`;
  }
  $("accessCard").innerHTML = access;
}

function evRow(ev) {
  const d = describe(ev);
  const t = blockTime.get(ev.block);
  return `<div class="ev${ev.isNew ? " new" : ""}"><div class="ev-ico ${d.cls}">${d.ico}</div><div><div>${d.html}</div>
    <div class="ev-meta">${t ? fmtDate(t) : `block ${ev.block}`} · ${txLink(ev.tx)}</div></div></div>`;
}

// ----- Registry -----
let regPage = 0;
function filteredCreds() {
  const q = $("regSearch").value.trim().toLowerCase().replace(/^#/, "");
  const st = $("regStatus").value, iss = $("regIssuer").value, mine = $("regMine").checked;
  return [...creds.values()].reverse().filter((c) => {
    if (st && credStatus(c) !== st) return false;
    if (iss && !same(c.issuer, iss)) return false;
    if (mine && !same(c.issuer, account)) return false;
    if (!q) return true;
    return String(c.id) === q || c.student.toLowerCase().includes(q) || c.hash.includes(q) || c.issuer.toLowerCase().includes(q) || (issuers.get(c.issuer)?.name || "").toLowerCase().includes(q);
  });
}

function renderRegistry() {
  // issuer filter options
  const sel = $("regIssuer"), cur = sel.value;
  sel.innerHTML = `<option value="">All issuers</option>` + [...issuers.entries()].map(([a, i]) => `<option value="${a}">${esc(i.name || short(a))}</option>`).join("");
  sel.value = cur;
  if (!synced) return;
  const rows = filteredCreds();
  const per = 25, pages = Math.max(1, Math.ceil(rows.length / per));
  regPage = Math.min(regPage, pages - 1);
  const slice = rows.slice(regPage * per, regPage * per + per);
  if (!rows.length) { $("regTable").innerHTML = `<p class="empty">${creds.size ? "No credentials match these filters." : "No credentials have been issued yet."}</p>`; return; }
  $("regTable").innerHTML = `<table><tr><th>Token</th><th>Status</th><th>Student</th><th>Issued by</th><th>Issued</th><th>Expires</th><th>Document hash</th><th></th></tr>
    ${slice.map((c) => {
      const s = credStatus(c);
      const canRevoke = !c.revoked && (role.admin || (role.issuer && same(c.issuer, account)));
      return `<tr><td><strong>#${c.id}</strong></td><td>${statusBadge(s)}${c.revoked ? `<div class="hint">${REASONS[c.reason] || ""}</div>` : ""}</td>
        <td>${addrLink(c.student)}</td><td>${issuerLabel(c.issuer)}<div>${addrLink(c.issuer)}</div></td>
        <td>${fmtDay(blockTime.get(c.block))}</td><td>${c.expiresAt ? fmtDay(c.expiresAt) : "Never"}</td>
        <td class="mono" title="${c.hash}">${c.hash.slice(0, 10)}…${c.hash.slice(-6)}</td>
        <td style="white-space:nowrap"><a href="${esc(verifyLink(c.hash))}" target="_blank" rel="noopener" class="btn small">Verify ↗</a>
          ${canRevoke ? `<button class="btn small" data-revoke="${c.id}">Revoke…</button>` : ""}</td></tr>`;
    }).join("")}</table>
    <div class="pager"><span>${rows.length} credential${rows.length === 1 ? "" : "s"}</span>
      ${pages > 1 ? `<span><button class="btn small" id="regPrev" ${regPage === 0 ? "disabled" : ""}>‹ Prev</button> Page ${regPage + 1} of ${pages} <button class="btn small" id="regNext" ${regPage >= pages - 1 ? "disabled" : ""}>Next ›</button></span>` : ""}</div>`;
  $("regPrev")?.addEventListener("click", () => { regPage--; renderRegistry(); });
  $("regNext")?.addEventListener("click", () => { regPage++; renderRegistry(); });
  $("regTable").querySelectorAll("[data-revoke]").forEach((b) => (b.onclick = () => { go("revoke"); $("revLookup").value = b.dataset.revoke; lookupRevoke(); }));
}

// ----- Activity -----
function filteredEvents() {
  const t = $("actType").value, mine = $("actMine").checked;
  return events.slice().reverse().filter((e) => {
    if (t === "Pause" ? !["Paused", "Unpaused"].includes(e.name) : t && e.name !== t) return false;
    if (mine && !same(e.actor, account)) return false;
    return true;
  });
}

function renderActivity() {
  if (!synced) return;
  const rows = filteredEvents().slice(0, 200);
  $("actTable").innerHTML = rows.length ? `<table><tr><th>When</th><th>Event</th><th>By</th><th>Block</th><th>Transaction</th></tr>
    ${rows.map((e) => { const d = describe(e); const t = blockTime.get(e.block); return `<tr><td style="white-space:nowrap">${t ? fmtDate(t) : "…"}</td>
      <td>${d.ico} ${d.html}</td><td>${e.actor ? (issuers.get(e.actor)?.name ? `${esc(issuers.get(e.actor).name)}<div>${addrLink(e.actor)}</div>` : addrLink(e.actor)) : "–"}</td>
      <td>${e.block}</td><td>${txLink(e.tx)}</td></tr>`; }).join("")}</table>
    <div class="pager"><span>${filteredEvents().length} event(s)${filteredEvents().length > 200 ? ", newest 200 shown (export CSV for all)" : ""}</span></div>`
    : `<p class="empty">No events match.</p>`;
}

// ----- Issuers -----
function renderIssuers() {
  if (!synced) return;
  if (!issuers.size) { $("issuerTable").innerHTML = `<p class="empty">No issuers accredited yet.</p>`; return; }
  const all = [...creds.values()];
  $("issuerTable").innerHTML = `<table><tr><th>Issuer</th><th>Wallet</th><th>Status</th><th>Issued</th><th>Revoked</th><th>Accredited</th>${role.admin ? "<th></th>" : ""}</tr>
    ${[...issuers.entries()].map(([a, i]) => {
      const mineC = all.filter((c) => same(c.issuer, a));
      return `<tr><td><strong>${esc(i.name || "(unnamed)")}</strong>${same(a, account) ? ` <span class="badge blue">You</span>` : ""}</td><td>${addrLink(a)}</td>
        <td>${i.active ? `<span class="badge green">Active</span>` : `<span class="badge red">Suspended</span>`}</td>
        <td>${mineC.length}</td><td>${mineC.filter((c) => c.revoked).length}</td><td>${fmtDay(blockTime.get(i.addedBlock))}</td>
        ${role.admin ? `<td>${i.active ? `<button class="btn small" data-suspend="${a}">Suspend…</button>` : `<button class="btn small" data-readd="${a}">Re-accredit…</button>`}</td>` : ""}</tr>`;
    }).join("")}</table>`;
  $("issuerTable").querySelectorAll("[data-suspend]").forEach((b) => (b.onclick = () => { go("admin"); $("suspendAddr").value = b.dataset.suspend; $("suspendAddr").focus(); }));
  $("issuerTable").querySelectorAll("[data-readd]").forEach((b) => (b.onclick = () => { go("admin"); $("addIssuerAddr").value = b.dataset.readd; $("addIssuerName").value = issuers.get(b.dataset.readd)?.name || ""; $("addIssuerName").focus(); }));
}

// ---------------------------------------------------------------------------
// Input helpers
// ---------------------------------------------------------------------------
async function hashFile(file) { return ethers.keccak256(new Uint8Array(await file.arrayBuffer())); }
function mark(el, ok) { el.classList.toggle("invalid", !ok); return ok; }
function checkAddress(el) {
  const v = el.value.trim();
  if (!mark(el, ethers.isAddress(v) && v !== ethers.ZeroAddress)) throw new Error(badChecksum(v) ? "Address checksum mismatch: a character is probably mistyped. Copy the address again." : "Enter a valid wallet address (0x followed by 40 hex characters).");
  return ethers.getAddress(v.toLowerCase());
}
function checkHash(el) {
  const v = el.value.trim();
  if (!mark(el, HASH_RE.test(v) && v !== ethers.ZeroHash)) throw new Error("Enter a valid document hash (0x + 64 hex characters), or drop the PDF.");
  return v.toLowerCase();
}
function dateToExpiry(el) {
  if (!el.value) { mark(el, true); return 0n; }
  const ts = Math.floor(new Date(`${el.value}T23:59:59`).getTime() / 1000);
  if (!mark(el, ts > Date.now() / 1000)) throw new Error("The expiry date must be in the future.");
  return BigInt(ts);
}
// A 0x+40-hex string that fails the mixed-case checksum is almost always a single mistyped character.
const badChecksum = (v) => /^0x[0-9a-fA-F]{40}$/.test(v) && !ethers.isAddress(v);
const prettyAddr = (a) => `<code>${a.slice(0, 6)}<strong>${a.slice(6, -4)}</strong>${a.slice(-4)}</code>`;

// Addresses that are almost certainly a mistake (soulbound: no fixing later).
async function studentWarnings(addr) {
  const w = [];
  if (account && same(addr, account)) w.push("this is your own connected wallet");
  if (same(addr, CONTRACT_ADDRESS)) w.push("this is the CredChain contract itself");
  const [isIssuer, isAdmin, code] = await Promise.all([
    readContract.hasRole(ISSUER_ROLE, addr), readContract.hasRole(ADMIN_ROLE, addr), readProvider.getCode(addr),
  ]);
  if (isIssuer) w.push("this address is an issuer");
  if (isAdmin) w.push("this address is the admin");
  if (code && code !== "0x" && !same(addr, CONTRACT_ADDRESS)) w.push("this is a smart contract, not a personal wallet");
  return w;
}

// ---------------------------------------------------------------------------
// Issue (single)
// ---------------------------------------------------------------------------
const issState = { fileName: "", hashNote: "", studentNote: "", studentOk: false, hashOk: false };

function renderIssuePreview() {
  const s = $("issStudent").value.trim(), h = $("issHash").value.trim();
  const exp = $("issExpiry").value;
  const issuerName = role.issuer ? role.name || "(unnamed issuer)" : "Your issuer wallet";
  $("issPreview").innerHTML = `<dl class="kv">
    <dt>Issued by</dt><dd><strong>${esc(issuerName)}</strong>${account ? `<div>${addrLink(account)}</div>` : ""}</dd>
    <dt>Student</dt><dd>${ethers.isAddress(s) ? prettyAddr(ethers.getAddress(s.toLowerCase())) : `<span class="hint">not set</span>`}</dd>
    <dt>Document</dt><dd>${HASH_RE.test(h) ? `<span class="mono">${h.slice(0, 14)}…${h.slice(-8)}</span>${issState.fileName ? `<div class="hint">${esc(issState.fileName)}</div>` : ""}` : `<span class="hint">not set</span>`}</dd>
    <dt>Reference</dt><dd>${esc($("issRef").value.trim()) || `<span class="hint">none</span>`}</dd>
    <dt>Expires</dt><dd>${exp ? new Date(`${exp}T23:59:59`).toLocaleDateString() : "Never"}</dd>
    <dt>Status</dt><dd>${issState.hashNote.includes("already") ? `<span class="err-text">Document already issued</span>` : paused ? `<span class="err-text">Contract paused</span>` : `<span class="ok-text">Ready when all fields are valid</span>`}</dd>
  </dl>`;
  const step = HASH_RE.test(h) ? (ethers.isAddress(s) ? 3 : 2) : 1;
  document.querySelectorAll("#page-issue .step").forEach((el, i) => el.classList.toggle("on", i < step));
}

async function checkIssueHash() {
  const h = $("issHash").value.trim(), out = $("issHashCheck");
  issState.hashNote = "";
  if (!h) { out.textContent = ""; renderIssuePreview(); return; }
  if (!HASH_RE.test(h)) { out.innerHTML = `<span class="warn-text">Not a valid hash yet (0x + 64 hex characters).</span>`; renderIssuePreview(); return; }
  try {
    const id = await readContract.hashToToken(h.toLowerCase());
    if (id > 0n) { issState.hashNote = "already"; out.innerHTML = `<span class="err-text">✗ This document was already issued as credential #${id}. Each PDF can only be issued once.</span>`; }
    else out.innerHTML = `<span class="ok-text">✓ New document, not issued before.</span>`;
  } catch { out.textContent = ""; }
  renderIssuePreview();
}

async function checkIssueStudent() {
  const v = $("issStudent").value.trim(), out = $("issCheck");
  if (!v) { out.textContent = ""; renderIssuePreview(); return; }
  if (!ethers.isAddress(v)) { out.innerHTML = badChecksum(v) ? `<span class="err-text">✗ Checksum mismatch: one character is probably mistyped. Ask the student to copy the address again.</span>` : `<span class="warn-text">Not a valid address yet.</span>`; renderIssuePreview(); return; }
  const a = ethers.getAddress(v.toLowerCase());
  out.innerHTML = `Issuing to ${prettyAddr(a)}. Compare the bold middle part with what the student gave you.`;
  try {
    const [w, ids] = await Promise.all([studentWarnings(a), readContract.credentialsOf(a)]);
    if (w.length) out.innerHTML += `<div class="err-text">⚠ ${esc(w.join("; "))}.</div>`;
    else if (ids.length) out.innerHTML += `<div class="hint">This student already holds ${ids.length} credential(s) on CredChain.</div>`;
  } catch {}
  renderIssuePreview();
}

function setupIssue() {
  const dz = $("issDrop"), fileIn = $("issFile");
  const take = async (f) => {
    if (!f) return;
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") { toast("failed", "Not a PDF", "Please choose the certificate PDF."); return; }
    $("issHash").value = await hashFile(f);
    issState.fileName = f.name;
    dz.classList.add("done");
    dz.querySelector("strong").textContent = `✓ ${f.name}`;
    mark($("issHash"), true);
    checkIssueHash();
  };
  dz.onclick = () => fileIn.click();
  $("issBrowse").onclick = (e) => { e.preventDefault(); e.stopPropagation(); fileIn.click(); };
  fileIn.onchange = () => take(fileIn.files[0]);
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("over"); };
  dz.ondragleave = () => dz.classList.remove("over");
  dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("over"); take(e.dataTransfer.files[0]); };
  $("issHash").oninput = () => { issState.fileName = ""; checkIssueHash(); };
  $("issStudent").oninput = checkIssueStudent;
  ["issRef", "issExpiry", "issUri"].forEach((id) => ($(id).oninput = renderIssuePreview));

  $("issueBtn").onclick = guarded("Issue credential", async () => {
    const student = checkAddress($("issStudent"));
    const hash = checkHash($("issHash"));
    const exp = dateToExpiry($("issExpiry"));
    const uri = $("issUri").value.trim();
    const w = await studentWarnings(student);
    if (w.length) throw new Error(`Check the student address: ${w.join("; ")}.`);
    if (!$("issConfirm").checked) { $("issConfirm").parentElement.classList.add("warn"); throw new Error("Tick the confirmation box first."); }
    $("issConfirm").parentElement.classList.remove("warn");
    const ref = $("issRef").value.trim();
    const rc = await runTx("Issue credential", "issue", [student, hash, exp, uri]);
    if (!rc) return;
    let tokenId = "?";
    for (const log of rc.logs) { try { const p = iface.parseLog(log); if (p?.name === "CredentialIssued") tokenId = p.args.tokenId.toString(); } catch {} }
    const link = verifyLink(hash);
    $("issResult").innerHTML = `<div class="callout green"><strong>✓ Credential #${tokenId} issued${ref ? ` (${esc(ref)})` : ""}.</strong>
      <div style="margin-top:6px">Send the student their PDF and this verification link:</div>
      <div class="row-actions"><input readonly value="${esc(link)}" id="issLink" /><button class="btn small" id="issCopy">Copy</button></div>
      <a href="${esc(link)}" target="_blank" rel="noopener">Open verification ↗</a> · ${txLink(rc.hash, "Transaction ↗")}${LOCAL ? "" : ` ·
      <a href="${EXPLORER}/nft/${CONTRACT_ADDRESS}/${tokenId}" target="_blank" rel="noopener">Token ↗</a>`}</div>`;
    $("issCopy").onclick = () => { navigator.clipboard?.writeText(link); toast("info", "Link copied", ""); };
    $("issStudent").value = $("issHash").value = $("issUri").value = $("issRef").value = ""; fileIn.value = "";
    $("issConfirm").checked = false; $("issCheck").textContent = $("issHashCheck").textContent = "";
    issState.fileName = ""; dz.classList.remove("done"); dz.querySelector("strong").textContent = "Drop the final PDF here";
    renderIssuePreview();
  });
}

// ---------------------------------------------------------------------------
// Batch issue
// ---------------------------------------------------------------------------
let batchRows = [];

function parseCsv(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, "")));
}

async function buildRowsFromFiles() {
  const csvF = $("batchCsv").files[0];
  if (!csvF) return null;
  const table = parseCsv(await csvF.text());
  if (!table.length) throw new Error("The CSV is empty.");
  let head = table[0].map((h) => h.toLowerCase());
  let wi = head.findIndex((h) => /wallet|address|student/.test(h));
  let fi = head.findIndex((h) => /file|pdf/.test(h));
  let hi = head.findIndex((h) => /hash/.test(h));
  let ni = head.findIndex((h) => /name|note|ref/.test(h));
  let body = table.slice(1);
  if (wi < 0) { wi = 0; fi = 1; body = table; } // no header row
  const pdfs = new Map();
  for (const f of $("batchPdfs").files) pdfs.set(f.name.toLowerCase(), f);
  const rows = [];
  for (const [i, r] of body.entries()) {
    const fileName = fi >= 0 ? r[fi] || "" : "";
    let hash = hi >= 0 ? r[hi] || "" : "";
    const problems = [];
    if (!hash && fileName) {
      const f = pdfs.get(fileName.toLowerCase()) || pdfs.get(`${fileName.toLowerCase()}.pdf`);
      if (f) hash = await hashFile(f); else problems.push(`PDF "${fileName}" not selected`);
    }
    rows.push({ line: i + 1, student: r[wi] || "", hash, note: [ni >= 0 ? r[ni] : "", fileName].filter(Boolean).join(" · "), problems });
  }
  return rows;
}

function buildRowsFromText() {
  return $("batchText").value.split("\n").map((raw, i) => ({ raw, i })).filter((x) => x.raw.replace(/#.*/, "").trim())
    .map(({ raw, i }) => {
      const note = raw.includes("#") ? raw.slice(raw.indexOf("#") + 1).trim() : "";
      const [a = "", h = ""] = raw.replace(/#.*/, "").trim().split(/[,;\s]+/);
      return { line: i + 1, student: a, hash: h, note, problems: [] };
    });
}

async function validateBatch() {
  $("batchBtn").disabled = true;
  let rows = await buildRowsFromFiles();
  if (!rows || !rows.length) rows = buildRowsFromText();
  if (!rows.length) throw new Error("Add a roster CSV + PDFs, or paste at least one line.");
  if (rows.length > 50) throw new Error(`${rows.length} rows. The maximum is 50 per transaction; split the roster into several batches.`);
  $("batchTable").innerHTML = `<p class="hint"><span class="spinner"></span> Checking ${rows.length} rows on-chain…</p>`;
  const seen = new Map();
  await Promise.all(rows.map(async (r) => {
    const okA = ethers.isAddress(r.student) && r.student !== ethers.ZeroAddress;
    const okH = HASH_RE.test(r.hash) && r.hash !== ethers.ZeroHash;
    if (!okA) r.problems.push(badChecksum(r.student) ? "address checksum mismatch (a character is probably mistyped)" : "invalid wallet address");
    else r.student = ethers.getAddress(r.student.toLowerCase());
    if (!okH && !r.problems.some((p) => p.includes("PDF"))) r.problems.push("invalid document hash");
    if (okH) {
      r.hash = r.hash.toLowerCase();
      if (seen.has(r.hash)) r.problems.push(`same document as row ${seen.get(r.hash)}`); else seen.set(r.hash, r.line);
      try { const id = await readContract.hashToToken(r.hash); if (id > 0n) r.problems.push(`already issued as #${id}`); } catch {}
    }
    if (okA) { try { r.problems.push(...(await studentWarnings(r.student))); } catch {} }
  }));
  batchRows = rows;
  const bad = rows.filter((r) => r.problems.length).length;
  $("batchTable").innerHTML = `<div class="callout ${bad ? "red" : "green"}">${bad ? `${bad} of ${rows.length} rows need fixing before you can sign.` : `All ${rows.length} rows look good. Review them once more, then sign.`}</div>
    <table><tr><th>#</th><th>Student wallet</th><th>Document hash</th><th>Note</th><th>Check</th></tr>
    ${rows.map((r) => `<tr><td>${r.line}</td><td>${ethers.isAddress(r.student) ? prettyAddr(r.student) : `<span class="err-text">${esc(r.student || "(empty)")}</span>`}</td>
      <td class="mono">${HASH_RE.test(r.hash) ? `${r.hash.slice(0, 12)}…${r.hash.slice(-6)}` : `<span class="err-text">${esc(r.hash || "(empty)")}</span>`}</td>
      <td>${esc(r.note)}</td><td>${r.problems.length ? `<span class="err-text">✗ ${esc(r.problems.join("; "))}</span>` : `<span class="ok-text">✓ OK</span>`}</td></tr>`).join("")}</table>`;
  $("batchBtn").disabled = bad > 0;
  $("batchBtn").textContent = `Sign & issue ${rows.length} credential${rows.length === 1 ? "" : "s"}`;
}

function setupBatch() {
  $("batchValidate").onclick = guarded("Validate batch", validateBatch);
  ["batchCsv", "batchPdfs", "batchText"].forEach((id) => $(id).addEventListener("input", () => { $("batchBtn").disabled = true; }));
  $("csvTemplate").onclick = (e) => {
    e.preventDefault();
    const blob = new Blob(["wallet,file,name\n0x0000000000000000000000000000000000000001,jane-doe-bsc.pdf,Jane Doe\n"], { type: "text/csv" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "credchain-batch-template.csv" });
    a.click(); URL.revokeObjectURL(a.href);
  };
  $("batchBtn").onclick = guarded("Batch issue", async () => {
    if (!batchRows.length || batchRows.some((r) => r.problems.length)) throw new Error("Validate the rows first.");
    if (!$("batchConfirm").checked) { $("batchConfirm").parentElement.classList.add("warn"); throw new Error("Tick the confirmation box first."); }
    $("batchConfirm").parentElement.classList.remove("warn");
    const exp = dateToExpiry($("batchExpiry"));
    const rows = batchRows;
    const rc = await runTx(`Batch issue (${rows.length})`, "batchIssue", [rows.map((r) => r.student), rows.map((r) => r.hash), exp]);
    if (!rc) return;
    const ids = [];
    for (const log of rc.logs) { try { const p = iface.parseLog(log); if (p?.name === "CredentialIssued") ids.push([p.args.tokenId.toString(), p.args.docHash]); } catch {} }
    const csv = "token_id,student,document_hash,verify_link,note\n" + ids.map(([id, h]) => { const r = rows.find((x) => x.hash === h); return [id, r?.student, h, verifyLink(h), csvCell(r?.note)].join(","); }).join("\n");
    $("batchTable").innerHTML = `<div class="callout green"><strong>✓ ${ids.length} credentials issued (#${ids[0]?.[0]}–#${ids.at(-1)?.[0]}).</strong> ${txLink(rc.hash, "Transaction ↗")}
      <div class="row-actions"><button class="btn small" id="batchReceipt">⤓ Download receipt CSV with verification links</button></div></div>`;
    $("batchReceipt").onclick = () => download("credchain-batch-receipt.csv", csv);
    batchRows = []; $("batchText").value = ""; $("batchCsv").value = ""; $("batchPdfs").value = ""; $("batchConfirm").checked = false; $("batchBtn").disabled = true;
  });
}

// ---------------------------------------------------------------------------
// Revoke
// ---------------------------------------------------------------------------
let revTarget = null;

async function lookupRevoke(hashOverride) {
  const out = $("revDetails");
  revTarget = null; updateRevokeBtn();
  const v = (hashOverride || $("revLookup").value).trim().replace(/^#/, "");
  if (!v) { out.innerHTML = ""; return; }
  out.innerHTML = `<p class="hint"><span class="spinner"></span> Looking up…</p>`;
  try {
    let id;
    if (HASH_RE.test(v)) { id = await readContract.hashToToken(v.toLowerCase()); if (id === 0n) throw new Error("No credential matches this document hash."); }
    else if (/^\d+$/.test(v) && Number(v) > 0) id = BigInt(v);
    else throw new Error("Enter a token ID (a whole number) or a document hash.");
    const [cred, holder] = await Promise.all([readContract.getCredential(id), readContract.ownerOf(id)]);
    const [[status], name, issuerActive] = await Promise.all([readContract.verify(cred.docHash), readContract.issuerName(cred.issuer), readContract.hasRole(ISSUER_ROLE, cred.issuer)]);
    const s = STATUS[Number(status)];
    const c = creds.get(id.toString());
    let can = false, why = "";
    if (cred.revoked) why = "Already revoked.";
    else if (!account) why = "Connect your wallet to revoke.";
    else if (role.admin) { can = true; why = "You are the registrar: you can revoke any credential, even while paused."; }
    else if (!same(cred.issuer, account)) why = "This credential was issued by a different wallet. Only that issuer or the registrar can revoke it.";
    else if (!role.issuer) why = "Your issuer wallet is suspended, so it can no longer revoke. Ask the registrar.";
    else if (paused) why = "The contract is paused. Only the registrar can revoke right now.";
    else { can = true; why = "You issued this credential and your wallet is still accredited."; }
    revTarget = can ? id : null;
    out.innerHTML = `<div class="cert-card ${s.toLowerCase()}">
      <div class="card-head"><h3 style="margin:0">Credential #${id}</h3>${statusBadge(s)}</div>
      <dl class="kv">
        <dt>Issued by</dt><dd><strong>${esc(name || "(unnamed issuer)")}</strong> ${addrLink(cred.issuer)} ${issuerActive ? "" : `<span class="badge red">suspended</span>`}</dd>
        <dt>Student</dt><dd>${addrLink(holder)}</dd>
        <dt>Issued</dt><dd>${fmtDate(cred.issuedAt)}</dd>
        <dt>Expires</dt><dd>${fmtDate(cred.expiresAt)}</dd>
        ${cred.revoked && c?.reason ? `<dt>Revoked for</dt><dd>${REASONS[c.reason]}</dd>` : ""}
        <dt>Document hash</dt><dd class="mono">${cred.docHash}</dd>
      </dl>
      <div class="callout ${can ? "green" : "amber"}">${can ? "✓" : "🔒"} ${esc(why)}</div></div>`;
    $("revConfirm").value = "";
  } catch (e) {
    out.innerHTML = `<div class="callout red">${esc(e.message?.startsWith("No credential") || e.message?.startsWith("Enter") ? e.message : friendlyError(e))}</div>`;
  }
  updateRevokeBtn();
}

function updateRevokeBtn() {
  const reason = document.querySelector('input[name="reason"]:checked');
  $("revokeBtn").disabled = !(revTarget && reason && $("revConfirm").value.trim() === revTarget.toString());
  if (revTarget) $("revokeBtn").textContent = `Revoke credential #${revTarget}`;
}

function setupRevoke() {
  $("revFind").onclick = () => lookupRevoke();
  $("revLookup").onkeydown = (e) => { if (e.key === "Enter") lookupRevoke(); };
  $("revPdfBtn").onclick = () => $("revPdf").click();
  $("revPdf").onchange = async () => { const f = $("revPdf").files[0]; if (f) { const h = await hashFile(f); $("revLookup").value = h; lookupRevoke(h); } };
  $("revConfirm").oninput = updateRevokeBtn;
  document.querySelectorAll('input[name="reason"]').forEach((r) => (r.onchange = updateRevokeBtn));
  $("revokeBtn").onclick = guarded("Revoke", async () => {
    const reason = Number(document.querySelector('input[name="reason"]:checked')?.value);
    const id = revTarget;
    const rc = await runTx(`Revoke #${id} (${REASONS[reason]})`, "revoke", [id, reason]);
    if (rc) { document.querySelectorAll('input[name="reason"]').forEach((r) => (r.checked = false)); setTimeout(() => lookupRevoke(id.toString()), 500); }
  });
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
function setupAdmin() {
  $("addIssuerBtn").onclick = guarded("Accredit issuer", async () => {
    const addr = checkAddress($("addIssuerAddr"));
    const nameEl = $("addIssuerName"), name = nameEl.value.trim();
    if (!mark(nameEl, name.length >= 2)) throw new Error("Enter the issuer's display name (it is shown on every verification).");
    if (same(addr, CONTRACT_ADDRESS)) throw new Error("That is the contract address, not a wallet.");
    await runTx(`Accredit ${name}`, "addIssuer", [addr, name], () => { $("addIssuerAddr").value = nameEl.value = ""; });
  });
  $("suspendBtn").onclick = guarded("Suspend issuer", async () => {
    const addr = checkAddress($("suspendAddr"));
    if (!(await readContract.hasRole(ISSUER_ROLE, addr))) throw new Error("That address is not an active issuer.");
    const nm = issuers.get(addr)?.name || short(addr);
    await runTx(`Suspend ${nm}`, "suspendIssuer", [addr], () => { $("suspendAddr").value = ""; });
  });
  $("pauseBtn").onclick = () => runTx("Pause contract", "pause", []);
  $("unpauseBtn").onclick = () => runTx("Unpause contract", "unpause", []);
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------
function download(name, text) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type: "text/csv" })), download: name });
  a.click(); URL.revokeObjectURL(a.href);
}
// A leading = + - @ would run as a formula in Excel, so such text gets an apostrophe in front.
const csvCell = (v) => `"${String(v ?? "").replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;

function setupExports() {
  $("regCsv").onclick = () => {
    const rows = filteredCreds().map((c) => [c.id, credStatus(c), c.revoked ? REASONS[c.reason] : "", c.student, issuers.get(c.issuer)?.name || "", c.issuer,
      blockTime.get(c.block) ? new Date(blockTime.get(c.block) * 1000).toISOString() : "", c.expiresAt ? new Date(c.expiresAt * 1000).toISOString() : "never", c.hash, c.tx, verifyLink(c.hash)]);
    download("credchain-registry.csv", ["token_id,status,revoke_reason,student,issuer_name,issuer,issued_at,expires_at,document_hash,tx,verify_link", ...rows.map((r) => r.map(csvCell).join(","))].join("\n"));
  };
  $("actCsv").onclick = () => {
    const rows = filteredEvents().map((e) => [blockTime.get(e.block) ? new Date(blockTime.get(e.block) * 1000).toISOString() : "", e.name, describe(e).text, e.actor || "", e.block, e.tx]);
    download("credchain-activity.csv", ["time,event,description,by,block,tx", ...rows.map((r) => r.map(csvCell).join(","))].join("\n"));
  };
}

// ---------------------------------------------------------------------------
// Navigation and boot
// ---------------------------------------------------------------------------
const TITLES = { dashboard: "Dashboard", registry: "Credential registry", activity: "Activity log", issue: "Issue credential", batch: "Batch issue", revoke: "Revoke credential", issuers: "Issuer roster", admin: "Administration", help: "Help & guidance" };

function go(page) {
  if (!TITLES[page]) page = "dashboard";
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  document.querySelectorAll(".page").forEach((p) => p.classList.toggle("hidden", p.id !== `page-${page}`));
  $("pageTitle").textContent = TITLES[page];
  $("sidebar").classList.remove("open");
  if (location.hash !== `#${page}`) history.replaceState(null, "", `#${page}`);
  window.scrollTo(0, 0);
}

async function main() {
  if (!LOCAL) $("contractLink").href = `${EXPLORER}/address/${CONTRACT_ADDRESS}`;
  document.querySelectorAll(".networkName").forEach((e) => { e.textContent = NETWORK_NAME; });
  $("contractLink").textContent = short(CONTRACT_ADDRESS);
  $("publicLink").href = PUBLIC_VERIFY_URL;
  document.querySelectorAll("#nav button").forEach((b) => (b.onclick = () => go(b.dataset.page)));
  document.querySelectorAll("[data-goto]").forEach((b) => (b.onclick = () => go(b.dataset.goto)));
  $("menuBtn").onclick = () => $("sidebar").classList.toggle("open");
  $("connectBtn").onclick = connect;
  $("switchBtn").onclick = switchToSepolia;
  ["regSearch", "regStatus", "regIssuer", "regMine"].forEach((id) => $(id).addEventListener("input", () => { regPage = 0; renderRegistry(); }));
  ["actType", "actMine"].forEach((id) => $(id).addEventListener("input", renderActivity));
  setupIssue(); setupBatch(); setupRevoke(); setupAdmin(); setupExports();
  renderIdentity(); renderIssuePreview();
  go(location.hash.slice(1));

  try { await initReadProvider(); }
  catch (e) { toast("failed", "Offline", esc(e.message)); return; }
  refreshStatus();
  await poll();
  setInterval(poll, 12000);

  if (wallet()) {
    wallet().on?.("accountsChanged", () => syncWallet());
    wallet().on?.("chainChanged", () => syncWallet());
    syncWallet().catch(() => {});
  }
}

main();
