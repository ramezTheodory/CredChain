// Deploys your own copy of CredChain and writes deployments/<network>.json.
// The official Sepolia deployment is already live (see README): you do not need this to use it.
//   npx hardhat run scripts/deploy.js --network localhost
//   npx hardhat run scripts/deploy.js --network sepolia
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const isLocal = ["hardhat", "localhost"].includes(hre.network.name);
  const admin = !isLocal && process.env.ADMIN_ADDRESS ? process.env.ADMIN_ADDRESS : deployer.address;
  if (!hre.ethers.isAddress(admin)) throw new Error(`ADMIN_ADDRESS is not a valid address: ${admin}`);

  console.log(`Deploying CredChain to ${hre.network.name} from ${deployer.address} (admin ${admin})...`);
  const c = await hre.ethers.deployContract("CredChain", [admin]);
  await c.waitForDeployment();
  const tx = c.deploymentTransaction();
  const receipt = await tx.wait();
  const { chainId } = await hre.ethers.provider.getNetwork();

  const out = {
    network: hre.network.name,
    chainId: Number(chainId),
    address: await c.getAddress(),
    admin,
    deployTx: tx.hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    deployedAt: new Date().toISOString(),
  };
  fs.mkdirSync("deployments", { recursive: true });
  // Never overwrite the record of the official deployment.
  const file = isLocal ? `${hre.network.name}.json` : `${hre.network.name}-${out.address}.json`;
  fs.writeFileSync(path.join("deployments", file), JSON.stringify(out, null, 2) + "\n");

  console.log(out);
  if (!isLocal) {
    console.log(`\nSaved deployments/${file}. To point the site at it, edit SEPOLIA_ADDRESS and deployBlock in web/config.js.`);
    console.log(`Verify the source (wait ~1 min): npx hardhat verify --network ${hre.network.name} ${out.address} ${admin}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
