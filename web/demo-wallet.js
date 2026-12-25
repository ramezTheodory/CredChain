// Demo wallet for the local test chain, so nobody has to import keys into MetaMask to practise.
// It holds no private keys: the local Hardhat node signs for its own unlocked, publicly known accounts.
// It is never created on Sepolia or on a hosted copy of the site (see config.js).
const ROLES = ["Admin", "Issuer", "Student", "Outsider"]; // same order as scripts/local.js

export function createDemoWallet(rpcUrl, chainIdHex) {
  const listeners = {};
  let accounts = null;
  let index = Number(sessionStorage.getItem("credchain.demoAccount")) || 0;

  async function rpc(method, params = []) {
    let res;
    try {
      res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
    } catch {
      throw new Error("The local test chain is not running. Start it with: npm run local");
    }
    const { result, error } = await res.json();
    if (error) throw Object.assign(new Error(error.message), { code: error.code, data: error.data });
    return result;
  }

  async function current() {
    accounts ??= await rpc("eth_accounts");
    return accounts[index] ? [accounts[index]] : [];
  }

  const demo = {
    async request({ method, params }) {
      if (method === "eth_accounts" || method === "eth_requestAccounts") return current();
      if (method === "eth_chainId") return chainIdHex;
      if (method === "wallet_switchEthereumChain") return null;
      return rpc(method, params);
    },
    on(event, fn) { (listeners[event] ||= []).push(fn); },
    removeListener(event, fn) { listeners[event] = (listeners[event] || []).filter((f) => f !== fn); },
  };

  // Bar at the top of the page: says this is practice, and picks who you are.
  const bar = document.createElement("div");
  bar.className = "demo-bar";
  bar.style.cssText = "position:sticky;top:0;z-index:1000;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;justify-content:center;padding:8px 16px;background:#5f3dc4;color:#fff;font:14px/1.4 system-ui,sans-serif";
  bar.innerHTML = `<strong>Local test chain</strong><span>Nothing here is real or public.</span>
    <label style="display:inline-flex;gap:6px;align-items:center;margin:0;color:#fff">You are
      <select id="demoRole" style="width:auto;margin:0;padding:3px 6px;border-radius:6px;border:0;color:#1d2433;background:#fff">${ROLES.map((r, i) => `<option value="${i}">${r}</option>`).join("")}</select></label>
    <a href="?chain=sepolia" style="color:#fff">Go to the real contract on Sepolia</a>`;
  document.body.prepend(bar);
  const select = bar.querySelector("select");
  select.value = String(index);
  select.onchange = async () => {
    index = Number(select.value);
    sessionStorage.setItem("credchain.demoAccount", index);
    const now = await current();
    (listeners.accountsChanged || []).forEach((fn) => fn(now));
  };
  return demo;
}
