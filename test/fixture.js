const { ethers } = require("hardhat");

// Shared setup for every test file: one deployed contract, one accredited issuer.
async function deployFixture() {
  const [admin, issuer, issuer2, student, student2, outsider] = await ethers.getSigners();
  const c = await ethers.deployContract("CredChain", [admin.address]);
  await c.addIssuer(issuer.address, "Faculty of Engineering");
  const h = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
  return { c, admin, issuer, issuer2, student, student2, outsider, h };
}

const Status = { NotFound: 0n, Valid: 1n, Revoked: 2n, Expired: 3n };

module.exports = { deployFixture, Status };
