<div align="center">

<img src="launcher/icon.png" width="88" alt="">

# CredChain

**Tamper-evident academic certificates on Ethereum**

[![Tests](https://github.com/ramezTheodory/CredChain/actions/workflows/ci.yml/badge.svg)](https://github.com/ramezTheodory/CredChain/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Contract](https://img.shields.io/badge/Sepolia-verified%20contract-2b8a3e)](https://sepolia.etherscan.io/address/0x878D3F984C925cfd0c82E1F995195B124537a5cc#code)

### [Open CredChain in your browser](https://rameztheodory.github.io/CredChain/)

Nothing to install. Prefer an app? [Download for Windows](https://github.com/ramezTheodory/CredChain/releases/latest/download/CredChain.exe) · [macOS and Linux](https://github.com/ramezTheodory/CredChain/releases/latest)

</div>

A university issues a certificate as a PDF and records its fingerprint (a keccak256 hash) on the blockchain.
Anyone can then drop the PDF on the CredChain site and see whether it is **valid**, **revoked**, **expired** or **not found**.
Changing one byte of the file changes the fingerprint, so an edited certificate no longer verifies.

![Verifying a certificate](docs/images/verify.png)

- **Nothing personal goes on-chain.** The PDF never leaves your browser. Only its hash is checked.
- **Many issuers, one admin.** The admin accredits and suspends issuers. Each issuer can revoke only its own certificates.
- **Every certificate has its own seal.** The site draws it from the hash, so two different files get two different seals.
- **Soulbound.** Each credential is an ERC-721 token that can never be transferred or sold.

## Try it

| I want to… | Do this | You need |
|---|---|---|
| **Open the site** | Go to [rameztheodory.github.io/CredChain](https://rameztheodory.github.io/CredChain/) | Any modern browser |
| **Run it as an app** | Download [CredChain.exe](https://github.com/ramezTheodory/CredChain/releases/latest/download/CredChain.exe) and double-click it | Windows 10 or 11 |
| **Open it from the source code** | **Code → Download ZIP**, unzip, double-click `start.bat` (macOS/Linux: `sh start.sh`) | Windows: nothing. Others: Python 3 or Node.js |
| **Try everything, as admin, issuer and student** | From the source code, double-click `start-local.bat` (or run `npm ci`, then `npm run local`) | [Node.js 20+](https://nodejs.org) |

## Download guide

### Windows, the app

1. Download [CredChain.exe](https://github.com/ramezTheodory/CredChain/releases/latest/download/CredChain.exe). If your browser warns about the file, choose **Keep**.
2. Double-click `CredChain.exe` in your Downloads folder.
3. If a blue **Windows protected your PC** window appears, click **More info**, then **Run anyway**. It appears because the app is not code-signed.
4. Your browser opens the site. If it doesn't, go to <http://localhost:5173>.
5. Keep the black window open while you use the site. Close it when you finish.

### Windows, without the app

Use this if the app is blocked or the download link doesn't work. There is nothing to install.

1. Download [the project as a ZIP file](https://github.com/ramezTheodory/CredChain/archive/refs/heads/main.zip).
2. Right-click the ZIP file and choose **Extract All**. Don't skip this: it doesn't work from inside the ZIP.
3. Open the extracted `CredChain-main` folder and double-click `start.bat`. If Windows asks, choose **Run** (or **More info**, then **Run anyway**).
4. Your browser opens the site. Keep the black window open while you use it.

### macOS and Linux

1. Download [the project as a ZIP file](https://github.com/ramezTheodory/CredChain/archive/refs/heads/main.zip) and unpack it.
2. Open a terminal in the `CredChain-main` folder and run `sh start.sh`. It needs Python 3 or Node.js.
3. Your browser opens the site. Press Ctrl+C in the terminal to stop.

### If something goes wrong

| Problem | What to do |
|---|---|
| The browser didn't open | Go to the address shown in the black window |
| The black window closes at once | Extract the ZIP first, then run `start.bat` from the extracted folder |
| "No wallet found" | Install [MetaMask](https://metamask.io) in the same browser and reload. You only need it to issue or revoke |
| "Could not reach any Sepolia RPC" | Check your internet connection. Some work and university networks block these servers |

## Using it

### The real contract, on Sepolia

The first three options use the contract that is already deployed on the Sepolia test network.
Verifying and browsing need no wallet. Issuing and revoking need [MetaMask](https://metamask.io) and a wallet the admin has accredited, so visitors can look but not issue.

The issuer names on Sepolia are entries we made for the demo. They do not mean that any institution takes part.

### Your own copy, on your computer

`npm run local` starts a private blockchain, deploys the contract, accredits an issuer, issues a sample certificate and opens the site.
A bar at the top of the page switches you between admin, issuer, student and outsider. **You don't need MetaMask or test ETH**, and nothing you do is public.

1. On **Verify**, download the sample certificate and drop it in. It is valid.
2. Switch to **Issuer** and issue any PDF of your own. Issue it again and the contract refuses the duplicate.
3. Revoke it, then verify it again.
4. Switch to **Outsider** and try to issue. The contract refuses.

Press Ctrl+C to stop. The chain is wiped each time.

## Two sites, one contract

| Site | Address | For |
|---|---|---|
| [Public site](https://rameztheodory.github.io/CredChain/) | `/` | Verifying certificates, students viewing their credentials, basic issuing and admin |
| [Staff portal](https://rameztheodory.github.io/CredChain/staff/) | `/staff/` | Registrars and faculties: registry with search and CSV export, batch issue, audit log |

![Staff portal](docs/images/staff-portal.png)

## The contract

| | |
|---|---|
| Address | [`0x878D3F984C925cfd0c82E1F995195B124537a5cc`](https://sepolia.etherscan.io/address/0x878D3F984C925cfd0c82E1F995195B124537a5cc#code) on Sepolia |
| Source verified on | [Etherscan](https://sepolia.etherscan.io/address/0x878D3F984C925cfd0c82E1F995195B124537a5cc#code) · [Sourcify](https://repo.sourcify.dev/11155111/0x878D3F984C925cfd0c82E1F995195B124537a5cc) · [Blockscout](https://eth-sepolia.blockscout.com/address/0x878D3F984C925cfd0c82E1F995195B124537a5cc?tab=contract) |
| Built with | Solidity 0.8.24 (optimizer 200 runs, EVM Cancun), OpenZeppelin 5.6.1 `ERC721`, `AccessControl`, `Pausable` |

| Function | Who | What it does |
|---|---|---|
| `verify(docHash)` | anyone | Status, token, holder, issuer and date for a document hash |
| `credentialsOf(student)` / `getCredential(id)` | anyone | Look up credentials |
| `issue(...)` / `batchIssue(...)` | accredited issuer | Record one certificate, or up to 50 at once |
| `revoke(id, reason)` | its issuer, or the admin | Mark as revoked: 1 error, 2 fraud, 3 withdrawn |
| `addIssuer(...)` / `suspendIssuer(...)` | admin | Manage who may issue |
| `pause()` / `unpause()` | admin | Emergency stop for issuing |

## For developers

```bash
npm ci
npm test            # 44 contract tests
npm run coverage
npm run gas:bench   # gas cost of each action
```

```
contracts/      the smart contract
test/           Hardhat tests
scripts/        local test chain, deployment, gas benchmark
web/            the public site, plain HTML and JavaScript, no build step
web/staff/      the staff portal
launcher/       the small Go program behind CredChain.exe
remix/          the same contract and 29 tests for the Remix IDE
deployments/    details of the Sepolia deployment
```

**Build the app yourself:** `go build -o CredChain.exe ./launcher` (Go 1.24 or newer).

**Deploy your own copy:** fill in `.env` from `.env.example`, run `npm run deploy:sepolia`, then follow the printed steps.

**Prefer Remix?** See [remix/README.md](remix/README.md).

## Limits

This is a university project on a test network. It has not been professionally audited and should not be used for real qualifications.
One admin wallet controls who may issue, so anyone relying on a credential is trusting that admin.

## Authors

Ramez Theodory · Omar Darwish · Ruwaya Almahadin

Released under the [MIT License](LICENSE). The site bundles [ethers](https://github.com/ethers-io/ethers.js) (MIT) and the Archivo font ([Open Font License](web/fonts/OFL.txt)).
