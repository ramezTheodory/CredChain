// Reads the contract's past events for the activity feed and the staff portal.
// Free RPCs only keep recent history, so anything older comes from Blockscout's public index.
// Verifying a certificate never uses this: that always asks the contract itself.
import { ABI, CONTRACT_ADDRESS, HISTORY_RPC } from "./config.js";
import { ethers } from "./vendor/ethers.min.js";

const RECENT = 2000; // blocks per RPC request: free RPCs cap the range
const PAGE = 1000; // Blockscout returns at most this many events at once
const iface = new ethers.Interface(ABI);
const hex = (n) => "0x" + n.toString(16);

async function fromIndex(from, to) {
  const found = new Map();
  while (from <= to) {
    const res = await fetch(HISTORY_RPC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{ address: CONTRACT_ADDRESS, fromBlock: hex(from), toBlock: hex(to) }] }),
    });
    const { result, error } = await res.json();
    if (!Array.isArray(result)) throw new Error(`History index: ${error?.message || error || res.status}`);
    for (const l of result) {
      const event = iface.parseLog({ topics: l.topics.filter(Boolean), data: l.data });
      if (!event) continue;
      const index = Number(l.logIndex);
      found.set(`${l.transactionHash}:${index}`, { fragment: event.fragment, args: event.args, blockNumber: Number(l.blockNumber), transactionHash: l.transactionHash, index });
    }
    if (result.length < PAGE) break;
    const last = Math.max(...result.map((l) => Number(l.blockNumber)));
    from = last > from ? last : from + 1; // read the last block again: it may have been cut in half
  }
  return [...found.values()].sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
}

async function fromRpc(contract, from, to) {
  const found = [];
  for (let at = from; at <= to; at += RECENT) found.push(...(await contract.queryFilter("*", at, Math.min(at + RECENT - 1, to))));
  return found;
}

// Each source backs up the other, so one of them being down doesn't empty the page.
const firstOf = (a, b) => a().catch((e) => (HISTORY_RPC ? b() : Promise.reject(e)));

export async function readEvents(contract, from, to) {
  const split = HISTORY_RPC ? Math.max(from, to - RECENT + 1) : from;
  const old = split > from ? await firstOf(() => fromIndex(from, split - 1), () => fromRpc(contract, from, split - 1)) : [];
  const recent = await firstOf(() => fromRpc(contract, split, to), () => fromIndex(split, to));
  return [...old, ...recent];
}
