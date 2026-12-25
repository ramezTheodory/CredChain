// Measures gas on the in-process Hardhat network.
//   npx hardhat run scripts/gas-bench.js
// Output is also written to docs/gas-bench.txt.
const hre = require("hardhat");
const fs = require("fs");

async function main() {
  const { ethers } = hre;
  const [admin, issuer, student] = await ethers.getSigners();
  const h = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
  const gas = async (txPromise) => (await (await txPromise).wait()).gasUsed;

  const c = await ethers.deployContract("CredChain", [admin.address]);
  const deployGas = (await c.deploymentTransaction().wait()).gasUsed;
  const addIssuerGas = await gas(c.addIssuer(issuer.address, "Faculty of Engineering"));
  const ci = c.connect(issuer);

  const issueFirst = await gas(ci.issue(student.address, h("first"), 0, "")); // first token for this student (cold slots)
  const issueNext = await gas(ci.issue(student.address, h("next"), 0, ""));
  const revokeGas = await gas(ci.revoke(1, 1));

  const rows = [
    ["deployment", deployGas, "one-time"],
    ["addIssuer", addIssuerGas, "admin only"],
    ["issue (student's 1st)", issueFirst, "1 credential"],
    ["issue (student's 2nd+)", issueNext, "1 credential"],
    ["revoke", revokeGas, "flag only, no burn"],
  ];
  for (const n of [10, 50]) {
    const students = Array.from({ length: n }, () => ethers.Wallet.createRandom().address);
    const hashes = students.map((_, i) => h(`batch-${n}-${i}`));
    const g = await gas(ci.batchIssue(students, hashes, 0));
    rows.push([`batchIssue (n = ${n})`, g, `${g / BigInt(n)} per credential`]);
  }

  const lines = [`network: ${hre.network.name}, solc ${hre.config.solidity.compilers[0].version}, optimizer runs 200`, ""];
  for (const [name, g, note] of rows) lines.push(`${name.padEnd(24)} ${g.toString().padStart(10)}  ${note}`);
  const text = lines.join("\n");
  console.log(text);
  fs.mkdirSync("docs", { recursive: true });
  fs.writeFileSync("docs/gas-bench.txt", text + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
