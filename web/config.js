// Which contract and which blockchain the two sites talk to.
import { ABI } from "./abi.js";
import { createDemoWallet } from "./demo-wallet.js";
export { ABI };

const SEPOLIA_ADDRESS = "0x878D3F984C925cfd0c82E1F995195B124537a5cc";

const NETWORKS = {
  // The real deployment. Do not change the address: it is the verified contract listed in the README.
  sepolia: {
    name: "Sepolia",
    chainId: 11155111,
    address: SEPOLIA_ADDRESS,
    deployBlock: 12355927,
    explorer: "https://sepolia.etherscan.io",
    // Public read-only RPCs, tried in order (no wallet needed).
    rpcs: ["https://ethereum-sepolia-rpc.publicnode.com", "https://sepolia.drpc.org", "https://rpc.sepolia.org"],
    history: "https://eth-sepolia.blockscout.com/api/eth-rpc", // past events, see history.js
  },
  // A private practice blockchain on your own computer, started with "npm run local".
  // The address is the same every time: first contract deployed by Hardhat's account #0.
  local: {
    name: "Local test chain",
    chainId: 31337,
    address: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    deployBlock: 0,
    explorer: null,
    rpcs: ["http://127.0.0.1:8545"],
    history: null, // the local chain keeps everything
  },
};

// "?chain=local" and "?chain=sepolia" switch networks, and the choice is remembered.
// Local mode only exists when the site itself runs on this computer, never on a hosted copy.
function pickNetwork() {
  if (!["localhost", "127.0.0.1"].includes(location.hostname)) return "sepolia";
  const asked = new URLSearchParams(location.search).get("chain");
  try {
    if (asked in NETWORKS) localStorage.setItem("credchain.chain", asked);
    return localStorage.getItem("credchain.chain") === "local" ? "local" : "sepolia";
  } catch {
    return asked === "local" ? "local" : "sepolia";
  }
}

const net = NETWORKS[pickNetwork()];
export const LOCAL = net === NETWORKS.local;
export const NETWORK_NAME = net.name;
export const CONTRACT_ADDRESS = net.address;
export const DEPLOY_BLOCK = net.deployBlock;
export const CHAIN_ID = net.chainId;
export const CHAIN_ID_HEX = "0x" + net.chainId.toString(16);
export const EXPLORER = net.explorer;
export const READ_RPCS = net.rpcs;
export const HISTORY_RPC = net.history;

// Free Sepolia test ETH (Google sign-in needed).
export const FAUCET_URL = "https://cloud.google.com/application/web3/faucet/ethereum/sepolia";
// Where the contract's source code is publicly verified (proof this site talks to the genuine contract).
export const VERIFIED_LINKS = {
  Etherscan: `https://sepolia.etherscan.io/address/${SEPOLIA_ADDRESS}#code`,
  Sourcify: `https://repo.sourcify.dev/11155111/${SEPOLIA_ADDRESS}`,
  Blockscout: `https://eth-sepolia.blockscout.com/address/${SEPOLIA_ADDRESS}?tab=contract`,
};
export const SOURCIFY_API = `https://sourcify.dev/server/v2/contract/11155111/${SEPOLIA_ADDRESS}`;

// The public verify page, found relative to this file, so shared links work wherever the site is hosted.
export const PUBLIC_VERIFY_URL = new URL("./", import.meta.url).href;

// MetaMask (or any injected wallet) on Sepolia, the built-in demo wallet on the local chain.
const demoWallet = LOCAL ? createDemoWallet(net.rpcs[0], CHAIN_ID_HEX) : null;
export const wallet = () => demoWallet || window.ethereum;
